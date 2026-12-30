/**
 * M-5864: what may leave the Hub's database for the audit record. A closed table: which class an action belongs to, what
 * it was about, and what its reason may say. Everything else a row holds stays behind and is counted: text, names, file
 * types and hashes, codes of invitations, ids that came from outside. Nothing is ever passed on because it "looks fine".
 *
 * Request and message ids partly come from browsers and Fleets, so they leave only as keyed codes: the same id gives the
 * same code, and the code opens nothing. People leave as codes of their own (people.ts).
 */
import { createHmac } from "node:crypto";
import type { DenialRow } from "../denials.js";
import { isId, type AuditActorKind, type AuditClass, type AuditEvent, type AuditTargetKind } from "./protocol.js";

/** A row of `hub_audit`, without the columns nobody here may read (content_ref, the hashes). */
export interface ChainRow {
  readonly sequence: number; readonly id: string; readonly at: number; readonly request_id: string; readonly actor: string; readonly action: string; readonly result: string;
  readonly message_id: string | null; readonly room_id: string | null; readonly fleet_id: string | null; readonly exposure_id: string | null;
  readonly owner_at_event: string | null; readonly grant_id: string | null; readonly reason_code: string | null;
}
export const CHAIN_COLUMNS = "sequence, id, at, request_id, actor, action, result, message_id, room_id, fleet_id, exposure_id, owner_at_event, grant_id, reason_code";
/** A row of `hub_audit_pending`: written from closed lists already (audit/pending.ts). */
export interface PendingRow {
  readonly sequence: number; readonly id: string; readonly at: number; readonly action: string; readonly reason: string; readonly channel: string;
  readonly actor_kind: string; readonly actor_id: string | null; readonly target_kind: string; readonly target_id: string | null; readonly target_person: string | null; readonly affected: number;
}
export const PENDING_COLUMNS = "sequence, id, at, action, reason, channel, actor_kind, actor_id, target_kind, target_id, target_person, affected";

/** The first part of an action's name decides, unless the whole name is listed. */
const FAMILIES: Readonly<Record<string, AuditClass>> = Object.freeze({
  // Who may do what, settings, connections and the record itself.
  "access": "admin", "administrator": "admin", "agent-test": "admin", "audit": "admin", "browser-certificate": "admin", "company-join": "admin", "directory": "admin",
  "enrolment-code": "admin", "exposure": "admin", "external-agent": "admin", "fleet": "admin", "grant": "admin", "group-policy": "admin", "group-resource": "admin",
  "hub": "admin", "hub-initialization": "admin", "mcp": "admin", "member": "admin", "member-origin": "admin", "owner": "admin", "pairing": "admin", "people-index": "admin", "person": "admin",
  "preview-share": "admin", "retention": "admin", "role": "admin", "settings": "admin", "team": "admin", "web-origin": "admin",
  // Signing in, browsers and computers.
  "device": "access", "session": "access",
  // What members do with agents and rooms.
  "agent": "activity", "answer": "activity", "authorize": "activity", "buttons": "activity", "direct-message": "activity", "direct-messages": "activity", "file": "activity",
  "personal": "activity", "poll": "activity", "question": "activity", "receipt": "activity", "representative": "activity", "room": "activity",
});
const ACTIONS: Readonly<Record<string, AuditClass>> = Object.freeze({
  "device.cap-updated": "admin", "session.limits-updated": "admin", "session.revoked": "admin",
  "exposure.activity-read": "activity", "exposure.room-discovery": "admin",
  "personal.computer": "admin", "personal.disconnect": "admin", "personal.enrollment": "admin", "personal.settings": "admin", "personal.published": "admin",
  "room.admin-archived": "admin", "room.admin-joined": "admin", "room.agent-added": "admin", "room.agent-request-settings": "admin", "room.created": "admin", "room.creators": "admin",
  "room.invitation-accepted": "admin", "room.invitation-cancelled": "admin", "room.invitation-created": "admin", "room.invitation-declined": "admin",
  "room.member-added": "admin", "room.member-removed": "admin", "room.member-role": "admin",
});
/** The class of an action, or null for one nobody has listed: it is recorded as `admin`, so nothing gets lost, and counted. */
export function auditClassOf(action: string): AuditClass | null {
  if (Object.hasOwn(ACTIONS, action)) return ACTIONS[action]!;
  const family = action.slice(0, action.indexOf("."));
  return Object.hasOwn(FAMILIES, family) ? FAMILIES[family]! : null;
}

/** Actions whose reason isn't a word: whose id it is, or that it stays behind on purpose. */
const REASONS: Readonly<Record<string, AuditTargetKind | "stays" | "person" | "filters">> = Object.freeze({
  "device.registered": "device", "device.removed": "device", "team.created": "team", "team.updated": "team", "team.deleted": "team",
  "preview-share.created": "share", "preview-share.stopped": "share",
  "person.directory-checked": "person", "person.eligibility-changed": "person",
  "audit.search": "filters", "audit.export-requested": "filters",
  "audit.gap": "stays", "audit.purge": "stays", "browser-certificate.selected": "stays", "device.cap-updated": "stays", "hub.settings.rename": "stays", "hub.update.check": "stays",
  "hub.update.outcome": "stays", "retention.changed": "stays", "role.assignment-expired": "stays", "session.limits-updated": "stays", "settings.directory-mount-ready": "stays",
  "member-origin.pending": "stays", "member-origin.confirmed": "stays", "web-origin.updated": "stays", "external-agent.rules-saved": "stays", "external-agent.rules-cleared": "stays",
});
/** What a search of the record was narrowed by: which kinds of filter, never what for. */
export const AUDIT_FILTER_WORDS = Object.freeze(["class", "action", "result", "person", "target", "fleet", "operation"] as const);
const FILTERS = /^(?:all|(?:class|action|result|person|target|fleet|operation)(?:-(?:class|action|result|person|target|fleet|operation)){0,6})$/;
/** Families whose reason is a hash, a version or a receipt. */
const STAY_BEHIND = /^(?:role|hub\.update|hub\.web-address|hub\.member-address)\.|^settings\.[a-z-]+-committed$/;
/** Every word a reason may be. The part before a colon counts; what follows it never leaves. */
export const REASON_WORDS: ReadonlySet<string> = new Set([
  // Answers the Hub gives everywhere.
  "addresses-changed", "with-addresses", "backpressure", "conflict", "denied", "expired", "incompatible", "invalid", "not-found", "revoked", "stale", "unavailable", "uncertain", "unsupported", "unverified",
  // What an owner asked for from their Fleet (owner-manage-model.ts).
  "extend", "grant", "intro", "previous-use", "quota", "revoke", "room-discovery", "room-remove", "sharing", "test",
  "absolute-limit", "active-to-disabled", "address-removed", "answer", "answered-together", "asker-withdrawn", "author", "authority", "automatic", "cannot-answer", "client-disconnected", "closed", "answered", "code", "device-pass-ended",
  "directory-changed", "disabled", "disabled-to-active", "eligible", "enabled", "finished-without-answer", "first-share", "fleet-offline", "idle-limit", "language", "limits-lowered", "manager", "manual", "muted",
  "not-eligible", "off", "on", "owner", "owner-close-pending", "owner-declined", "owner-stopped-sharing", "password", "record-behind", "paused", "personal-people-only", "policy-unavailable", "provider-unavailable", "publication-changed", "publication-refused",
  "question", "refresh-reuse", "resumed", "room-manager", "sender", "server", "share-needs-reshare", "too-large", "turned-off", "turned-on", "unmuted", "web-address-changed", "withdrawn",
]);

export type DroppedField = "action" | "reason" | "id" | "actor" | "result";
export interface AuditCodes {
  /** The code of a person (`realm/id`), always the same one. */
  person(id: string): string;
  /** A keyed code for an id that isn't the Hub's own. */
  of(kind: "operation" | "flow" | "mark", value: string): string;
}
/** A key of its own for the codes, made from the Hub's private one. */
export function auditCodeOf(contentKey: Buffer): AuditCodes["of"] {
  const key = createHmac("sha256", contentKey).update("agend.hub.audit-record.v1").digest();
  return (kind, value) => createHmac("sha256", key).update(`${kind}\u0000${value}`).digest("hex").slice(0, 32);
}
const PERSON = /^[^\s/\u0000-\u001f\u007f]{1,256}\/[^\s\u0000-\u001f\u007f]{1,256}$/;
const RESULT: readonly string[] = ["allowed", "denied", "held", "completed"];
const ACTION = /^[a-z][a-z0-9.-]{0,63}$/;

type StoredActor = { kind?: unknown; person?: { realm?: unknown; objectId?: unknown }; fleetId?: unknown } | null;
const readActor = (text: string): StoredActor => { try { return JSON.parse(text) as StoredActor; } catch { return null; } };

export function projectChainRow(row: ChainRow, codes: AuditCodes, drop: (field: DroppedField) => void): AuditEvent {
  const own = (value: string | null): string | null => { if (value === null) return null; if (isId(value)) return value; drop("id"); return null; };
  const person = (value: string | null): string | null => { if (value === null) return null; if (PERSON.test(value)) return codes.person(value); drop("id"); return null; };
  const action = ACTION.test(row.action) ? row.action : (drop("action"), "unlisted"), group = auditClassOf(action);
  if (!group && action !== "unlisted") drop("action");
  let actorKind: AuditActorKind = "unknown", actor: string | null = null;
  const who = readActor(row.actor);
  // Outside the `try`: a person whose code can't be stored right now is a batch to send later, not an event without its person.
  if (who?.kind === "person" && typeof who.person?.realm === "string" && typeof who.person.objectId === "string") {
    actor = person(`${who.person.realm}/${who.person.objectId}`); actorKind = actor ? "person" : "unknown";
  } else if (who?.kind === "member") { actorKind = "member"; actor = typeof who.fleetId === "string" ? own(who.fleetId) : null; }
  else if (who?.kind === "local-host") actorKind = "local-host";   // a link's own label stays behind
  else drop("actor");

  let targetKind: AuditTargetKind | null = null, target: string | null = null, reason: string | null = null;
  const about = (kind: AuditTargetKind, value: string | null): void => { if (value !== null) { targetKind = kind; target = value; } };
  about("agent", own(row.exposure_id));
  if (action.startsWith("grant.")) about("grant", own(row.grant_id));
  const text = row.reason_code, rule = Object.hasOwn(REASONS, action) ? REASONS[action]! : STAY_BEHIND.test(action) ? "stays" : null;
  if (text) {
    const colon = text.indexOf(":"), word = colon < 0 ? text : text.slice(0, colon);
    if (rule === "stays") { /* known, and not for the record */ }
    else if (rule === "filters") { if (FILTERS.test(text)) reason = text; else drop("reason"); }
    else if (rule === "person") {
      if (REASON_WORDS.has(word)) reason = word; else drop("reason");
      about("person", person(colon < 0 ? null : text.slice(colon + 1)));
    } else if (rule) about(rule, own(text));
    else if (REASON_WORDS.has(word)) reason = word;
    else { reason = "other"; drop("reason"); }
  }
  if (target === null) about("person", person(row.owner_at_event));
  return {
    sequence: row.sequence, at: Math.max(0, row.at), class: group ?? "admin", action, result: (RESULT.includes(row.result) ? row.result : (drop("result"), "held")) as AuditEvent["result"], reason,
    actorKind, actor, targetKind, target, room: own(row.room_id), fleet: own(row.fleet_id),
    operation: isPlaceholder(row.request_id) ? null : codes.of("operation", row.request_id), flow: row.message_id === null ? null : codes.of("flow", row.message_id), affected: 1, last: null, network: null,
  };
}
/** What stands in a request id's place when there was no request. */
const isPlaceholder = (value: string): boolean => value === "" || value === "-" || value === "retention";

export function projectPendingRow(row: PendingRow, codes: AuditCodes, drop: (field: DroppedField) => void): AuditEvent {
  const group = auditClassOf(row.action);
  if (!group) drop("action");
  const word = REASON_WORDS.has(row.reason) ? row.reason : (drop("reason"), "other");
  const mine = (value: string | null): string | null => value === null ? null : PERSON.test(value) ? codes.person(value) : (drop("id"), null);
  const who = row.actor_kind === "person" ? mine(row.actor_id) : null;
  const actorKind: AuditActorKind = who ? "person" : row.actor_kind === "local-host" || row.actor_kind === "system" ? row.actor_kind : "unknown";
  const thing = row.target_id !== null && isId(row.target_id) ? row.target_id : null, whom = mine(row.target_person);
  const kind = row.target_kind === "session" || row.target_kind === "device" || row.target_kind === "settings" ? row.target_kind : null;
  return {
    sequence: row.sequence, at: Math.max(0, row.at), class: group ?? "admin", action: ACTION.test(row.action) ? row.action : "unlisted", result: "completed", reason: word, actorKind, actor: who,
    // Whose sign-in or browser it was says more than an id nobody can look up.
    targetKind: whom && !thing ? "person" : kind, target: thing ?? whom, room: null, fleet: null, operation: null, flow: null, affected: Math.max(1, row.affected), last: null, network: null,
  };
}

/** Closed lists already (audit/denials.ts); the account it was about, when the directory knew one, leaves as its code. */
export function projectDenial(row: DenialRow, codes: AuditCodes): AuditEvent {
  const target = row.person === null ? null : codes.person(row.person);
  return { sequence: row.sequence, at: row.at, class: "refused", action: `refused.${row.channel}`, result: "denied", reason: row.reason, actorKind: "unknown", actor: null,
    targetKind: target ? "person" : null, target, room: null, fleet: null, operation: null, flow: null, affected: row.count, last: row.last, network: row.network };
}
