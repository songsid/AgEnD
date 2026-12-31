/** Protected local operation records. A profile alone is never a company-join binding. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readPrivateFile } from "../private-files.js";
import { epoch, hash, uuid, parseStrictJson, validated } from "../validation.js";
import { joinBindingSchema, validateJoinBinding, verifierSchema } from "./protocol.js";
import { createJoinPrivate, deleteJoinPrivate, syncJoinPrivateForRead, writeJoinPrivate } from "./private.js";
export interface JoinLocalSession {
  readonly ownerKey: object; readonly sessionId: string; readonly authorityEpoch: number; readonly hostHere: boolean; readonly fleetOrigin?: string;
  /** #6243: a verified admin's session over the fixed public link. It never carries on an attempt that returns to another address. */
  readonly overLink?: true;
  current(): boolean;
}
export interface JoinLocalAuthority { session: JoinLocalSession; confirmedCurrent(): boolean }
export const localJoinSnapshotSchema = z.strictObject({ membership: z.boolean(), binding: hash.nullable() });
export type JoinLocalSnapshot = z.infer<typeof localJoinSnapshotSchema>;
const journalSchema = z.strictObject({ v: z.literal(1), operationId: uuid, handoffId: uuid, binding: joinBindingSchema,
  privateKey: z.string().max(2048), verifier: verifierSchema, browserState: hash, certificatePem: z.string().max(16 * 1024),
  sessionId: hash, authorityEpoch: epoch, hostConfirmed: z.boolean(), snapshot: localJoinSnapshotSchema,
  createdAt: epoch, deadline: epoch, stage: z.enum(["preparing", "pending", "durable", "active", "held", "cancelled", "ended"]),
  reason: z.string().max(64).nullable(), issued: z.boolean(), outcomeKnown: z.boolean(), issuedHash: hash.nullable(),
  profileDigest: hash.nullable(), replaceProfile: hash.nullable(), intendedBinding: hash.nullable(), enableIntent: z.boolean(), journalCommitId: uuid, remoteState: z.string().max(64).nullable() });
export type LocalJoinJournal = z.infer<typeof journalSchema>;
export const LOCAL_JOIN_RETENTION_MS = 30 * 86_400_000;
export const LOCAL_JOIN_OPEN_LIMIT = 1024;
export const localJoinPath = (id: string) => `hub-member/company-joins/${validated(uuid, id)}.json`;
export function readLocalJoin(home: string, id: string): LocalJoinJournal {
  const record = validated(journalSchema, parseStrictJson(readPrivateFile(home, localJoinPath(id), 48 * 1024)));
  if (record.operationId !== id || record.binding.operationId !== id || record.deadline > record.createdAt + 600_000) throw Error("Join journal differs");
  validateJoinBinding(record.binding); // Upgrading cannot revive an old same-hostname browser handoff.
  syncJoinPrivateForRead(home, localJoinPath(id));
  return record;
}
export function saveLocalJoin(home: string, input: LocalJoinJournal, current: () => boolean): void {
  const record = validated(journalSchema, input);
  writeJoinPrivate(home, localJoinPath(record.operationId), JSON.stringify(record), current);
}
export function createLocalJoin(home: string, input: LocalJoinJournal, current: () => boolean): void {
  if (!current()) throw Error("Join operation changed");
  const record = validated(journalSchema, input);
  createJoinPrivate(home, localJoinPath(record.operationId), JSON.stringify(record));
  if (!current()) throw Error("Join operation changed");
}
export function deleteLocalJoin(home: string, id: string, current: () => boolean, syncDir = true): void {
  const validId = validated(uuid, id);
  deleteJoinPrivate(home, localJoinPath(validId), current, syncDir);
  try {
    const sidecar = `hub-member/company-display/op-${validId}.json`;
    if (existsSync(join(home, sidecar))) deleteJoinPrivate(home, sidecar, current, false);
  } catch { /* display sidecar is non-authoritative */ }
}
export interface CompanyBindingMarker { operationId: string; profileDigest: string; journalCommitId: string }
export function companyBindingSettled(home: string, marker: CompanyBindingMarker, hubId: string, profileDigest: string | null): boolean {
  try {
    if (!marker || profileDigest === null || marker.profileDigest !== profileDigest) return false;
    const r = readLocalJoin(home, marker.operationId);
    return r.stage === "active" && r.binding.hub.hubId === hubId && r.profileDigest === profileDigest && r.journalCommitId === marker.journalCommitId;
  } catch { return false; }
}
/**
 * M-4142: a company join that is still connecting. Its binding marker is saved, but the journal is not "active" yet: the
 * Hub's ack is still on its way. The member side cannot be built until then (currentBinding() is null), so its pairing hold
 * is expected and is not a failure while the operation is live (pending/durable, before its deadline). A held, cancelled or
 * ended operation, a passed deadline, or no marker at all: not connecting, and the hold is a real one.
 */
export function companyJoinConnecting(home: string, now: number): boolean {
  try {
    const statePath = "hub-member/state.json";
    if (!existsSync(join(home, statePath))) return false;
    const state = parseStrictJson(readPrivateFile(home, statePath)) as { companyJoin?: Partial<CompanyBindingMarker> } | null;
    const marker = state?.companyJoin;
    if (!marker || typeof marker.operationId !== "string") return false;
    const r = readLocalJoin(home, marker.operationId);
    return (r.stage === "pending" || r.stage === "durable") && now < r.deadline
      && r.profileDigest === marker.profileDigest && r.journalCommitId === marker.journalCommitId;
  } catch { return false; }
}
export function currentLocalJoinId(home: string): string | null {
  const path = "hub-member/company-join-current.json";
  if (!existsSync(join(home, path))) return null;
  const id = validated(z.strictObject({ v: z.literal(1), operationId: uuid }), parseStrictJson(readPrivateFile(home, path, 512))).operationId;
  syncJoinPrivateForRead(home, path); return id;
}
export function selectLocalJoin(home: string, id: string, current: () => boolean): void {
  const path = "hub-member/company-join-current.json", value = JSON.stringify({ v: 1, operationId: validated(uuid, id) });
  if (!current()) throw Error("Join operation changed");
  if (existsSync(join(home, path))) writeJoinPrivate(home, path, value, current); else createJoinPrivate(home, path, value);
}
