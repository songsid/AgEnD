import type Database from "better-sqlite3";
import { scratchDatabase } from "./scratch-database.js";
import { createServer as netServer } from "node:net";
import { mkdtempSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { provisionHubIdentity } from "../../src/hub/tls.js";
import { HubTransportStore, migrateHubTransportStore } from "../../src/hub/store.js";
import { HubPairingService } from "../../src/hub/pairing.js";
import { HubServer, type HubServerOptions } from "../../src/hub/server.js";
import { beginHubPairing, claimHubPairing } from "../../src/hub/pairing-client.js";
import type { HubMemberExposureApi } from "../../src/hub/member/exposure-api.js";
import { HubMemberProfileStore } from "../../src/hub/profile.js";
import { HubMemberClient, type HubMemberLink, type HubClientOptions } from "../../src/hub/client.js";
import { operationDigest } from "../../src/hub/identity.js";
import type { HubDirectory, HubRequestContext, HubMemberFrame } from "../../src/hub/types.js";
import { hubListenerPorts } from "./hub-listener-ports.js";
export function publishAgentWithSharingPolicy(api: HubMemberExposureApi, agent: string, expectedRevision = 0) {
  const view = api.publish({ agent, dataViewId: "agent", tools: [], expectedRevision });
  const share = api.sharingPolicy?.(agent);
  if (!share || share.exposureId !== view.exposureId || !api.saveSharingPolicy) throw new Error("Fixture share unavailable");
  api.saveSharingPolicy({
    agent, exposureId: share.exposureId, consentId: share.consentId,
    expectedVersion: 0, level: 1, text: "Answer questions about the fixture project.",
  }, { platform: "web", id: "fixture-owner" }, () => {});
  return view;
}

export async function freeHubPort(): Promise<number> {
  const server = netServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port; await new Promise<void>(resolve => server.close(() => resolve())); return port;
}
export async function hubRig(options: { serverSecrets?: HubServerOptions["secrets"]; clientSecrets?: HubClientOptions["secrets"]; parentDir?: string; clientLog?: HubClientOptions["log"]; serverReady?: HubServerOptions["ready"]; clientRecommendations?: boolean; serverConnected?: HubServerOptions["connected"]; serverLog?: HubServerOptions["log"]; serverCapabilities?: readonly string[]; clientCapabilities?: readonly string[];
  clientRoomContext?: HubClientOptions["roomContext"];
  clientAgentIntro?: HubClientOptions["agentIntro"];
  /** M-4183 S-322: the member opts in to owner-manage-v1 when the Hub offers it (no hello slot). */
  clientOwnerManage?: HubClientOptions["ownerManage"];
  /** A suite may supply a held socket from hubListenerPorts; its TLS listener adopts that same handle. */
  memberPort?: number;
  serverDisplayName?: HubServerOptions["displayName"];
  /** M-4183 S-317: the Hub's owner-manage-v1 handler (absent: the Hub never offers it). */
  serverOwner?: HubServerOptions["owner"];
  /** M-2901: the Hub's signed web-address statement (server) and the member's receiver of it (client). */
  externalAddresses?: HubServerOptions["externalAddresses"];
  serverWebOrigin?: HubServerOptions["webOrigin"]; clientWebOrigin?: HubClientOptions["webOrigin"];
  /** M-5430: the features each end takes over the connect header. */
  serverHeaderFeatures?: HubServerOptions["headerFeatures"]; clientHeaderFeatures?: HubClientOptions["headerFeatures"];
  /** Phase 1 Fleet values; offered only to a reporting Hub. */
  clientInfo?: HubClientOptions["fleetInfo"];
  /** #3429 B: the member's dial order (a pending relocation's `to`, then the anchor). */
  clientDial?: HubClientOptions["dial"] } = {}) {
  const parent = options.parentDir ?? join(process.cwd(), ".artifacts"); mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, "hub-net-test-")); chmodSync(root, 0o700);
  const cleanups: Array<() => void | Promise<void>> = [() => rmSync(root, { recursive: true, force: true })];
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    const errors: unknown[] = [];
    for (const dispose of cleanups.splice(0).reverse()) {
      try { await dispose(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Member fixture cleanup failed");
  };
  try {
    const memberHome = join(root, "member"); mkdirSync(memberHome, { mode: 0o700 });
    // Explicit ports (including another fixture's leases) remain owned by the caller.
    const ports = options.memberPort == null ? hubListenerPorts() : null;
    if (ports) cleanups.push(ports.close);
    const port = options.memberPort ?? await ports!.next();
    const memberOrigin = `https://127.0.0.1:${port}`, identity = await provisionHubIdentity({ home: root, memberOrigin });
    const owner = { realm: "directory", objectId: randomUUID() }; let eligible = true, enabled = true, floor = 0;
    const directory: HubDirectory = { realm: "directory", signIn: async () => ({ ok: false, reason: "invalid-credentials" }), checkEligibility: async () => eligible ? { eligible: true, person: { key: owner, login: "owner", dn: "private", groups: [] } } : { eligible: false, reason: "disabled" }, close: async () => {} };
    const ctx: HubRequestContext = { requestId: randomUUID(), current: async () => ({ kind: "directory", person: owner, sessionId: randomUUID() }), requirePerson: async () => owner, requireAdmin: async () => ({ kind: "local-host", sessionId: randomUUID(), directoryBinding: owner }) };
    const db = scratchDatabase(join(root, "test.sqlite")); cleanups.push(() => { db.close(); }); chmodSync(join(root, "test.sqlite"), 0o600); db.exec("CREATE TABLE audit (value TEXT)"); migrateHubTransportStore(db);
    const store = new HubTransportStore(db, { floor: { read: () => floor, raise: n => { floor = n; } }, appendAudit: (value, tx) => { tx.prepare("INSERT INTO audit VALUES(?)").run(JSON.stringify(value)); } }); store.initialize();
    const received: HubMemberFrame[] = [], holds: Array<{ fleet: string | null; code: string }> = [];
    let server!: HubServer;
    const pairing = new HubPairingService({ store, directory, identity: { ...identity, memberOrigin, webOrigin: `https://127.0.0.1:${port + 1}` }, enabled: () => enabled, fenceFleet: (id, reason) => server?.fenceFleet(id, reason), refreshAuthorization: () => server?.refreshAuthorization() });
    let serverGate: (() => Promise<void>) | undefined;
    let receiver: HubServerOptions["receive"] | undefined;
    server = new HubServer({ secrets: options.serverSecrets, home: root, hubId: identity.hubId, memberOrigin, displayName: options.serverDisplayName, listen: { host: "127.0.0.1", port }, pairing, capabilities: options.serverCapabilities, headerFeatures: options.serverHeaderFeatures, webOrigin: options.serverWebOrigin, externalAddresses: options.externalAddresses,
      ready: options.serverReady, connected: options.serverConnected, log: options.serverLog, ...(options.serverOwner ? { owner: options.serverOwner } : {}),
      current: () => enabled, hold: (fleet, code) => holds.push({ fleet, code }), receive: async (frame, link) => {
        received.push(frame); await serverGate?.(); if (!link.current()) return;
        if (receiver) return receiver(frame, link);
        const common = { v: 1 as const, requestId: frame.requestId, linkEpoch: link.linkEpoch };
        if (frame.type === "reconcile") return { ...common, type: "reconcile", payload: { receipts: [], nextReceiptSequence: 0, more: false } };
        if (frame.type === "authorize.request") return { ...common, type: "authorize.result", payload: { ok: true, lease: { decisionId: randomUUID(), messageId: frame.payload.messageId, operationId: frame.payload.operationId, phase: frame.payload.phase,
          operationDigest: operationDigest(frame.payload), exposureRevision: frame.payload.exposureRevision, revocationVersion: store.read().revocationVersion, linkEpoch: link.linkEpoch, expiresAt: Date.now() + 5_000 } } };
      } }); cleanups.push(() => server.close()); await server.start();
    const clients: HubMemberClient[] = [];
    cleanups.push(async () => { for (const client of clients) await client.close(); });
    const pair = async (home = memberHome) => {
      const offer = await pairing.create(ctx, owner);
      const pending = await beginHubPairing({ home, memberOrigin, code: offer.code, current: () => enabled });
      await pairing.confirmOwner(ctx, pending.pairingId, pending.fingerprint); await pairing.approve(ctx, pending.pairingId, pending.fingerprint);
      await claimHubPairing({ home, hubId: identity.hubId, approvedFingerprint: pending.fingerprint, expectedProfileDigest: null, current: () => enabled });
      return new HubMemberProfileStore(home, identity.hubId).readProfile();
    };
    /** `capabilities`: the optional features this member offers ([] stands in for an older member). */
    const client = (onFrame: (frame: any, link: HubMemberLink) => Promise<void> = async () => {}, reconcileGate?: () => Promise<void>, capabilities?: readonly string[], home = memberHome) => {
      const state: { link: HubMemberLink | null; holds: string[]; syncs: number } = { link: null, holds: [], syncs: 0 };
      const value = new HubMemberClient({ secrets: options.clientSecrets, home, hubId: identity.hubId, memberOrigin, current: () => enabled, log: options.clientLog, fleetInfo: options.clientInfo, receiveRecommendations: options.clientRecommendations, roomContext: options.clientRoomContext, agentIntro:options.clientAgentIntro, ownerManage: options.clientOwnerManage, capabilities: capabilities ?? options.clientCapabilities, headerFeatures: options.clientHeaderFeatures, webOrigin: options.clientWebOrigin, ...(options.clientDial ? { dial: options.clientDial } : {}),
        reconcile: async link => { state.link = link; state.syncs++; await link.exchange({ v: 1, type: "reconcile", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: { afterReceiptSequence: 0, messages: [] } }, "reconcile"); await reconcileGate?.(); }, receive: onFrame,
        hold: code => state.holds.push(code), random: () => 0 }); clients.push(value); return { value, state };
    };
    return { root, memberHome, memberOrigin, identity, owner, directory, db, store, pairing, ctx, server, received, holds, pair, client,
      disableOwner: () => { eligible = false; }, disable: () => { enabled = false; }, setServerGate: (gate?: () => Promise<void>) => { serverGate = gate; },
      setReceive: (receive: HubServerOptions["receive"]) => { receiver = receive; },
      close };
  } catch (error) { await close(); throw error; }
}
