import { createHash, randomUUID } from "node:crypto";
import { APP_MESSAGE_RULE, MUSE_DOOR_MESSAGE_RULE } from "./app-message-origin.js";
import { escapeInboundBody, escapeInboundField, humanReceiptMarker, type HumanPresentation } from "./inbound-presentation.js";
import type Database from "better-sqlite3";
import type { DeliveryStatusItem, DeliveryStatusSelector, DeliveryStatusPage } from "./delivery-outbox.js";
import { t } from "./locale.js";
import { renderCrossInstanceHandoffMetadata, type AgentMode } from "./cross-instance-envelope.js";
import type { ForwardKind } from "./forwarded-message.js";
import { isHumanAuthority, platformAuthority, receiptAuthority, type HumanAuthority } from "./authority/web-authority.js";

/** Recognition only, stamped from a current signed-in session; never a go-ahead. */
export interface WebSessionIdentity {
  readonly platform: "discord" | "telegram" | "host";
  readonly adapter_id: string;
  readonly user_id: string;
  readonly session_handle: string;
}
export function isWebSessionIdentity(value: unknown): value is WebSessionIdentity {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return ["platform", "adapter_id", "user_id", "session_handle"].every(key => Object.hasOwn(v, key))
    && typeof v.platform === "string" && ["discord", "telegram", "host"].includes(v.platform)
    && [v.adapter_id, v.user_id].every(x => typeof x === "string" && x.length > 0 && x.length <= 256 && !/[\r\n\x00]/.test(x))
    && typeof v.session_handle === "string" && /^[a-f0-9]{16}$/.test(v.session_handle)
    && (v.platform !== "host" || v.adapter_id === "host" && v.user_id === "operator");
}

/** Server-owned ingress facts. Labels and Web session identity are not platform authority. */
export interface HumanOrigin {
  platform: "discord" | "telegram" | "web";
  adapter_id: string | null;
  user_id: string | null;
  username: string | null;
  platform_message_id: string | null;
  ingress: "message" | "action" | "web";
  anchor_message_id?: string;
  event_id?: string;
  /**
   * #1939: web traffic only — what web admission found for the session that sent it (authority/web-authority.ts).
   * Server-owned like the rest, never read from a message; the receipt stores it in its own column, not in `origin`.
   */
  authority?: HumanAuthority;
  /**
   * M-5992: the message held one the person forwarded. "bare": they typed nothing beside it, so its receipt carries no
   * authority (who sent it stays); "with_comment": the receipt covers the comment, never the forwarded words.
   */
  forward?: ForwardKind;
  /** Session account recognition is independent of the receipt's authority. */
  web_identity?: WebSessionIdentity;
}

/** The chat app a stored origin names: its own platform, or for a web message the app its session's account is on. */
export const receiptApp = (origin: HumanOrigin | undefined): string | undefined =>
  origin?.platform !== "web" ? origin?.platform : isWebSessionIdentity(origin.web_identity) ? origin.web_identity.platform : undefined;

export interface NativeHumanAdmissionBasis {readonly kind:"guild"|"group"|"user";readonly id:string;readonly roomId:string}
const nativeIngress=new WeakMap<HumanOrigin,Readonly<NativeHumanAdmissionBasis>>();
export function admittedNativeHumanIngress(origin:HumanOrigin):Readonly<NativeHumanAdmissionBasis>|null{return nativeIngress.get(origin)??null;}

/** Called only by trusted SDK event producers, never on text/agent metadata. */
export function nativeHumanOrigin(platform: "telegram" | "discord", adapterId: string, userId: string,
  username: string | undefined, isBot: boolean | undefined, messageId: string | null,
  action?: { anchor: string; event: string }, admission?:NativeHumanAdmissionBasis): HumanOrigin | undefined {
  if (isBot !== false || !adapterId || !userId) return undefined;
  const origin:HumanOrigin={
    platform, adapter_id: adapterId, user_id: userId, username: username ?? null,
    platform_message_id: action ? null : messageId, ingress: action ? "action" : "message",
    ...(action ? { anchor_message_id: action.anchor, event_id: action.event } : {}),
  };
  if(admission&&["guild","group","user"].includes(admission.kind)&&[admission.id,admission.roomId].every(value=>typeof value==="string"&&value.length>0&&value.length<=256&&!/[\x00-\x1f\x7f]/.test(value)))
    nativeIngress.set(origin,Object.freeze({kind:admission.kind,id:admission.id,roomId:admission.roomId}));
  return origin;
}

/** Ephemeral ingress evidence stays out of the strict stored origin and cannot be supplied by body/meta text. */
const webIngress = new WeakMap<HumanOrigin, Readonly<{guest:boolean;sessionHandle?:string}>>();
export function admittedHumanWebIngress(origin:HumanOrigin):Readonly<{guest:boolean;sessionHandle?:string}>|null {
  return webIngress.get(origin)??null;
}
/** Platform actor fields stay null. Independent session recognition never grants web-verified authority. */
export function webHumanOrigin(action = false, authority?: HumanAuthority, identity?: WebSessionIdentity, guest?: boolean, sessionHandle?: string): HumanOrigin {
  const origin:HumanOrigin={ platform: "web", adapter_id: null, user_id: null, username: null,
    platform_message_id: null, ingress: action ? "action" : "web", ...(authority ? { authority } : {}), ...(identity ? { web_identity: { ...identity } } : {}) };
  // The admitted route is not account recognition or authority, and never enters the receipt's origin JSON.
  // An invalid/mismatched private fact supplies no scoped-ingress proof; legacy receipt rendering stays unchanged.
  if(guest!==undefined&&(sessionHandle===undefined||/^[a-f0-9]{16}$/.test(sessionHandle)&&(!identity||identity.session_handle===sessionHandle)))
    webIngress.set(origin,Object.freeze({guest,...(sessionHandle?{sessionHandle}:{})}));
  return origin;
}

export type HumanWriteMode = "idle_submit" | "native_queue_handoff" | "steer" | "raw_paste";
export type HumanPositiveTag = "unique-id-pane" | "composer-empty-steer" | "composer-empty-queue" | "composer-empty-idle"
  /** #3731: an ACP agent's own word that it has the prompt (an update of the turn, or its answer to `session/prompt`) from the agent process the receipt was bound to. */
  | "acp-turn";
export interface HumanReceiptProof {
  receipt_id: string;
  verification_id: string;
  wire_sha256: string;
  owner_key: string;
  mode: HumanWriteMode;
  tag: HumanPositiveTag;
}
export interface HumanReceiptAttempt {
  receiptId: string;
  verificationId: string;
  expectedWireHash: string;
  ownerKey: string;
  marker?: string;
  current: () => boolean;
  proof?: HumanReceiptProof;
}

export function humanBodyHash(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

const objectIds = new WeakMap<object, string>();
/** Process-local object identity; a new process cannot settle an old binding. */
export function humanOwnerObjectId(owner: object): string {
  let id = objectIds.get(owner);
  if (!id) { id = randomUUID(); objectIds.set(owner, id); }
  return id;
}

export function isHumanPositiveProof(proof: unknown): proof is HumanReceiptProof {
  if (!proof || typeof proof !== "object") return false;
  const p = proof as Record<string, unknown>;
  if (!["receipt_id", "verification_id", "wire_sha256", "owner_key", "mode", "tag"].every(key => Object.hasOwn(p, key))) return false;
  if (typeof p.receipt_id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(p.receipt_id)
    || p.verification_id !== "hmsg-" + p.receipt_id
    || typeof p.wire_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(p.wire_sha256)
    || typeof p.owner_key !== "string" || !p.owner_key) return false;
  if (p.tag === "unique-id-pane") return p.mode === "idle_submit" || p.mode === "native_queue_handoff" || p.mode === "steer";
  if (p.tag === "acp-turn") return p.mode === "idle_submit" || p.mode === "steer";
  return p.mode === "steer"
    && (p.tag === "composer-empty-steer" || p.tag === "composer-empty-queue" || p.tag === "composer-empty-idle");
}

export interface HumanReceiptRow {
  receipt_id: string;
  message_id: string;
  target_instance: string;
  manager_boot_id: string;
  original_body: string;
  original_sha256: string;
  origin_json: string;
  wire_body: string | null;
  wire_sha256: string | null;
  owner_key: string | null;
  input_kind: string;
  state: "queued" | "delivered" | "uncertain";
  proof_tag: HumanPositiveTag | "owned-native-exec" | null;
  proof_mode: HumanWriteMode | "native_exec" | null;
  created_at: string;
  updated_at: string;
  delivered_at: string | null;
  /** #1939: the HumanAuthority written at admission (JSON); null on a row from before — see receiptAuthority. */
  authority_json: string | null;
}

export function initializeHumanReceipts(db: Database.Database): void {
  db.exec([
    "CREATE TABLE IF NOT EXISTS human_delivery_receipts (",
    "receipt_id TEXT PRIMARY KEY,message_id TEXT NOT NULL UNIQUE,target_instance TEXT NOT NULL,manager_boot_id TEXT NOT NULL,",
    "original_body TEXT NOT NULL,original_sha256 TEXT NOT NULL,origin_json TEXT NOT NULL,",
    "wire_body TEXT,wire_sha256 TEXT,owner_key TEXT,input_kind TEXT NOT NULL,",
    "state TEXT NOT NULL CHECK (state IN ('queued','delivered','uncertain')),",
    "proof_tag TEXT,proof_mode TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,delivered_at TEXT);",
    "CREATE INDEX IF NOT EXISTS idx_human_receipt_retention ON human_delivery_receipts(updated_at);",
    // #2122 §5.4: delivered messages per instance per UTC hour, counted where a receipt becomes delivered (kept 400 days).
    "CREATE TABLE IF NOT EXISTS usage_message_hours (instance TEXT NOT NULL, hour INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (instance, hour));",
  ].join("\n"));
  // #1939: added in place; rows from before keep NULL, which reads as their platform's meaning.
  const columns = db.prepare("PRAGMA table_info(human_delivery_receipts)").all() as Array<{ name: string }>;
  if (!columns.some(c => c.name === "authority_json")) db.exec("ALTER TABLE human_delivery_receipts ADD COLUMN authority_json TEXT");
}

/** Server-only admission; no origin is read from an agent payload or tool argument. */
export function createHumanReceipt(db: Database.Database, input: {
  targetInstance: string; originalBody: string; origin: HumanOrigin; inputKind: string; managerBootId: string; platformTier?: "admin" | "guest";
}): HumanReceiptRow {
  if (!input.targetInstance || Buffer.byteLength(input.originalBody, "utf8") > 64 * 1024
    || !["discord", "telegram", "web"].includes(input.origin.platform)
    || !["fleet_inbound", "steer", "btw", "raw_paste"].includes(input.inputKind)
    || !["message", "action", "web"].includes(input.origin.ingress)
    || (input.origin.platform !== "web" && (!input.origin.adapter_id || !input.origin.user_id || input.origin.ingress === "web"))
    || (input.origin.platform === "web" && (input.origin.adapter_id !== null || input.origin.user_id !== null || input.origin.username !== null || input.origin.platform_message_id !== null))
    || (input.origin.ingress === "action" && input.origin.platform_message_id !== null)
    || (input.origin.forward !== undefined && (input.origin.ingress === "action" || !["bare", "with_comment"].includes(input.origin.forward)))
    || (input.origin.web_identity !== undefined && (input.origin.platform !== "web" || !isWebSessionIdentity(input.origin.web_identity)
      || input.origin.authority?.actor && (input.origin.authority.actor.adapter_id !== input.origin.web_identity.adapter_id
        || input.origin.authority.actor.user_id !== input.origin.web_identity.user_id)))
    // #1939: only web admission writes authority, and only the shape it writes; platform authority comes from the origin.
    || (input.origin.authority !== undefined && (input.origin.platform !== "web" || !isHumanAuthority(input.origin.authority)
      || input.origin.authority.kind === "platform"))) throw new Error("Human verification evidence is unavailable");
  const { authority: webAuthority, ...stored } = input.origin;
  // M-5992: nothing typed, nothing authorized. The origin still says who sent it.
  const authority = JSON.stringify(stored.forward === "bare" ? { kind: "none", actor: null, authority_epoch: webAuthority?.authority_epoch ?? 0 }
    : stored.platform === "web" ? webAuthority ?? { kind: "none", actor: null, authority_epoch: 0 } : { ...platformAuthority(stored, 0), tier: input.platformTier });
  const origin = JSON.stringify(stored);
  if (Buffer.byteLength(origin, "utf8") > 4096) throw new Error("Human verification origin exceeds its bound");
  const id = randomUUID(), now = new Date().toISOString();
  db.prepare("INSERT INTO human_delivery_receipts " +
    "(receipt_id,message_id,target_instance,manager_boot_id,original_body,original_sha256,origin_json,input_kind,state,created_at,updated_at,authority_json) " +
    "VALUES (?,?,?,?,?,?,?,?,'queued',?,?,?)")
    .run(id, "hmsg-" + id, input.targetInstance, input.managerBootId, input.originalBody, humanBodyHash(input.originalBody), origin, input.inputKind, now, now, authority);
  return getHumanReceipt(db, id)!;
}

export function getHumanReceipt(db: Database.Database, id: string): HumanReceiptRow | undefined {
  return db.prepare("SELECT * FROM human_delivery_receipts WHERE receipt_id=?").get(id) as HumanReceiptRow | undefined;
}

/** Bind once at the final owned write preparation, after wake/reconnect waits. */
export function bindHumanReceipt(db: Database.Database, id: string, target: string, ownerKey: string, wire: string, managerBootId: string): HumanReceiptRow {
  if (!ownerKey || Buffer.byteLength(wire, "utf8") > 256 * 1024) throw new Error("Human verification wire evidence is unavailable");
  return db.transaction(() => {
    const row = getHumanReceipt(db, id);
    if (!row || row.target_instance !== target || row.manager_boot_id !== managerBootId) throw new Error("Human verification owner is unavailable");
    const hash = humanBodyHash(wire);
    if (row.owner_key !== null) {
      if (row.owner_key !== ownerKey || row.wire_sha256 !== hash) throw new Error("Human verification binding changed");
      return row;
    }
    db.prepare("UPDATE human_delivery_receipts SET owner_key=?,wire_body=?,wire_sha256=?,updated_at=? WHERE receipt_id=? AND owner_key IS NULL")
      .run(ownerKey, wire, hash, new Date().toISOString(), id);
    return getHumanReceipt(db, id)!;
  })();
}

/**
 * M-5142: a person's message that was never written (a stop kept it for the next CLI, M-4446) is sent by that next CLI.
 * Its receipt may move to that CLI's own write, so the write that really happens can settle it. The caller holds the
 * kept record on file, and the record proves that no writer pasted the message: it goes in the paste's own tick. Any
 * binding the receipt has is therefore an earlier writer's that never pasted it. Only a receipt for this target that
 * this manager admitted, that is not delivered and is not a native exec owner's. Anything else is refused, and the
 * receipt stays as it was.
 */
export function humanReceiptMayMove(row: HumanReceiptRow | undefined, target: string, managerBootId: string): row is HumanReceiptRow {
  return !!row && row.target_instance === target && row.manager_boot_id === managerBootId && row.state !== "delivered"
    && row.input_kind === "fleet_inbound" && !row.owner_key?.startsWith('["native-exec-v1",');
}
export function rebindUnwrittenHumanReceipt(db: Database.Database, id: string, target: string,
  ownerKey: string, wire: string, managerBootId: string): HumanReceiptRow {
  if (!ownerKey || Buffer.byteLength(wire, "utf8") > 256 * 1024) throw new Error("Human verification wire evidence is unavailable");
  return db.transaction(() => {
    const row = getHumanReceipt(db, id);
    if (!row || row.target_instance !== target || row.manager_boot_id !== managerBootId) throw new Error("Human verification owner is unavailable");
    const hash = humanBodyHash(wire);
    if (row.owner_key === ownerKey) {
      if (row.wire_sha256 !== hash) throw new Error("Human verification binding changed");
      return row;
    }
    if (!humanReceiptMayMove(row, target, managerBootId)) throw new Error("Human verification binding changed");
    // Compare-and-set on the binding read here: another move in between is refused, never overwritten.
    const moved = db.prepare("UPDATE human_delivery_receipts SET owner_key=?,wire_body=?,wire_sha256=?,updated_at=? "
      + "WHERE receipt_id=? AND state!='delivered' AND owner_key IS ?")
      .run(ownerKey, wire, hash, new Date().toISOString(), id, row.owner_key);
    if (moved.changes !== 1) throw new Error("Human verification binding changed");
    return getHumanReceipt(db, id)!;
  })();
}

/** An owned unknown result may close pending evidence; it never grants or overwrites a positive proof. */
export function settleHumanReceipt(db: Database.Database, id: string, target: string, ownerKey: string,
  proof: unknown, currentOwnerKey: string | null): boolean {
  return db.transaction(() => {
    const row = getHumanReceipt(db, id);
    if (!row || row.target_instance !== target || row.owner_key !== ownerKey || row.state === "delivered"
      || row.owner_key?.startsWith('["native-exec-v1",')) return false;
    let positive: HumanReceiptProof | null = null;
    if (isHumanPositiveProof(proof)) {
      const modeMatches = row.input_kind === "steer" || row.input_kind === "btw"
        ? proof.mode === "steer" : row.input_kind === "fleet_inbound" && (proof.mode === "idle_submit" || proof.mode === "native_queue_handoff");
      if (modeMatches && proof.receipt_id === id && proof.verification_id === row.message_id
        && proof.owner_key === ownerKey && currentOwnerKey === ownerKey
        && proof.wire_sha256 === row.wire_sha256 && row.wire_body !== null
        && humanBodyHash(row.wire_body) === row.wire_sha256 && humanBodyHash(row.original_body) === row.original_sha256) positive = proof;
    }
    const at = new Date(), now = at.toISOString();
    const moved = db.prepare("UPDATE human_delivery_receipts SET state=?,proof_tag=?,proof_mode=?,updated_at=?,delivered_at=? WHERE receipt_id=? AND state!='delivered'")
      .run(positive ? "delivered" : "uncertain", positive?.tag ?? null, positive?.mode ?? null, now, positive ? now : null, id);
    // #2122 §5.4: the first move to delivered — from queued or from uncertain — counts once, in this transaction, in the
    // hour of its real delivered_at. A receipt already delivered never got here (the guard above and the UPDATE's own).
    if (positive && moved.changes === 1) {
      db.prepare("INSERT INTO usage_message_hours (instance, hour, count) VALUES (?, ?, 1) ON CONFLICT(instance, hour) DO UPDATE SET count = count + 1")
        .run(row.target_instance, Math.floor(at.getTime() / 3_600_000) * 3_600_000);
    }
    return positive !== null;
  })();
}

/** #2122: delivered messages per instance and UTC hour in [from, to) — what the usage report counts as messages. */
export function deliveredMessageHours(db: Database.Database, from: number, to: number): Array<{ instance: string; hour: number; count: number }> {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage_message_hours'").get();
  if (!table) return [];
  return db.prepare("SELECT instance, hour, count FROM usage_message_hours WHERE hour >= ? AND hour < ?").all(from, to) as Array<{ instance: string; hour: number; count: number }>;
}
/** #2122: drop message counts older than the usage rollup keeps (400 days). */
export function pruneMessageHours(db: Database.Database, before: number): number {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage_message_hours'").get();
  if (!table) return 0;
  return db.prepare("DELETE FROM usage_message_hours WHERE hour < ?").run(before).changes;
}

/**
 * #1939 §10: the highest revocation epoch any stored receipt was stamped with (0: none) — every web receipt, web-verified or
 * none, carries the epoch in force when it was written. The authority state must never be behind it: a state file deleted
 * or restored from an older copy would otherwise bring revoked receipts back.
 */
export function maxWebAuthorityEpoch(db: Database.Database): number {
  const row = db.prepare("SELECT MAX(CAST(json_extract(authority_json,'$.authority_epoch') AS INTEGER)) AS epoch FROM human_delivery_receipts "
    + "WHERE authority_json IS NOT NULL AND json_valid(authority_json)").get() as { epoch: number | null } | undefined;
  return Number.isSafeInteger(row?.epoch) && (row!.epoch as number) > 0 ? row!.epoch as number : 0;
}

/** Read-only operator compatibility: an older database simply has no human receipts. */
export function queryHumanReceipt(db: Database.Database, caller: string | null, selector: DeliveryStatusSelector): DeliveryStatusPage | null {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='human_delivery_receipts'").get();
  if (!table || selector.correlationId) return null;
  const field = selector.messageId ? "message_id" : "receipt_id";
  const id = selector.messageId ?? selector.deliveryId ?? selector.operationId;
  if (!id || (selector.cursor && selector.cursor !== id)) return null;
  const row = db.prepare("SELECT * FROM human_delivery_receipts WHERE " + field + "=?").get(id) as HumanReceiptRow | undefined;
  if (!row) return null;
  if (selector.cursor) return { items: [], next_cursor: null };
  if (caller !== null && row.target_instance !== caller
    && !db.prepare("SELECT 1 FROM delivery_forward_edges WHERE reference_kind='human' AND reference_id=? AND receiver_instance=? LIMIT 1")
      .get(row.receipt_id, caller)) return { items: [], next_cursor: null };
  const origin = JSON.parse(row.origin_json) as HumanOrigin;
  // #1939 S1: who authorized it, next to origin and proof_kind (delivery evidence); a web-verified receipt names its account.
  const authority = receiptAuthority(origin, row.authority_json ?? null);
  const identity = origin.platform === "web" && isWebSessionIdentity(origin.web_identity) ? origin.web_identity : null;
  const item: DeliveryStatusItem = {
    delivery_id: row.receipt_id, operation_id: row.receipt_id, correlation_id: null,
    source_instance: (authority.kind === "web-verified" || authority.kind === "web-guest-authorized") && authority.actor
      ? "human:web:" + authority.actor.adapter_id + ":" + authority.actor.user_id
      : identity ? "human:web:" + identity.adapter_id + ":" + identity.user_id
      : "human:" + origin.platform + ":" + (origin.user_id ?? "unknown"),
    target_instance: row.target_instance, kind: "human_inbound", state: row.state, attempt_no: 0,
    created_at: row.created_at, updated_at: row.updated_at,
    status_summary: t("delivery.status_" + row.state),
    error_summary: null, safe_to_retry: false, message_id: row.message_id, content_sha256: row.original_sha256,
    delivery_mode: row.proof_mode === "steer" ? "steer" : "idle_queue", submission_mode: row.proof_mode, consumed_at: null, consumed_via: null,
    origin, wire_content_sha256: row.wire_sha256, delivered_at: row.delivered_at,
    proof_kind: row.proof_tag,
    authority,
    ...(caller !== null && selector.messageId ? { content: row.original_body } : {}),
  };
  if (caller !== null && selector.messageId) {
    const edges = db.prepare("SELECT sender_instance AS source_instance,forwarding_message_id AS message_id,created_at AS forwarded_at " +
      "FROM delivery_forward_edges WHERE reference_kind='human' AND reference_id=? AND receiver_instance=? " +
      "ORDER BY created_at DESC,forwarding_delivery_id DESC LIMIT 1").all(row.receipt_id, caller) as DeliveryStatusItem["forwarded_by"];
    if (edges?.length) item.forwarded_by = edges;
  }
  return { items: [item], next_cursor: null };
}

/** Preserve the existing sanitizer in one place; receipts hash these actual prepared bytes. */
export function prepareDeliveryWire(body: string, preserveExactBytes = false): string {
  const fence = String.fromCharCode(96).repeat(3);
  const parts = body.split(fence);
  return !preserveExactBytes && (parts.length - 1) % 2 !== 0 ? parts.join("") : body;
}

export function steerInboundEnvelope(inbound: string): string {
  const banner = "[STEERING — mid-task course correction. Fold this into the CURRENT work if one is active.]\n";
  const marker = inbound.match(/^\[(?:agend-(?:delivery|human)-id|hid):[^\]\r\n]+\]\r?\n/);
  return marker ? marker[0] + banner + inbound.slice(marker[0].length) : banner + inbound;
}

/**
 * M-4293: a message a CLI swallowed when its sign-in had ended, sent again after the sign-in. The agent is told it is
 * late, when it first arrived (UTC), and — for a person's message — that its receipt belonged to the first delivery.
 * After the leading delivery marker, like the steer banner, so the marker still leads the paste.
 */
export function signInRedeliveryEnvelope(inbound: string, firstAt: number, fromPerson: boolean): string {
  const when = new Date(firstAt).toISOString().replace(/\.\d{3}Z$/, "Z");
  const banner = fromPerson
    ? `[SENT AGAIN — this first arrived at ${when} while the AI account was signed out, so it was not handled then. It is late. Its receipt was for the first delivery; treat it as a past request, not a fresh go-ahead.]\n`
    : `[SENT AGAIN — this first arrived at ${when} while the AI account was signed out, so it was not handled then. It is late.]\n`;
  const marker = inbound.match(/^\[(?:agend-(?:delivery|human)-id|hid):[^\]\r\n]+\](?:\r?\n| )/);
  if (!marker) return inbound.startsWith("[SENT AGAIN — ") ? inbound : banner + inbound;
  // A message swallowed again keeps its one note (the wire kept for it already carries it).
  if (inbound.slice(marker[0].length).startsWith("[SENT AGAIN — ")) return inbound;
  const lead = marker[0].endsWith(" ") ? marker[0].slice(0, -1) + "\n" : marker[0];
  return lead + banner + inbound.slice(marker[0].length);
}

export const BTW_INBOUND_PREFIX = "[BTW — side question from the user. Answer it separately without changing or interrupting the CURRENT work.]\n";
/** A retained side question keeps its durable marker leading for strict restart proof. Ordinary BTW bytes stay unchanged. */
export function btwInboundEnvelope(inbound: string, deliveryId?: string): string {
  const lead = deliveryId ? `[agend-delivery-id:${deliveryId}]\n` : null;
  return lead && inbound.startsWith(lead) ? lead + BTW_INBOUND_PREFIX + inbound.slice(lead.length) : BTW_INBOUND_PREFIX + inbound;
}


/** One formatter for human wire bytes and their immutable evidence snapshot. */
export function formatHumanInboundMessage(content: string, meta: Record<string, string>, mode: AgentMode, presentation: HumanPresentation = {}): string {
  // Receiptless app traffic gets a self-contained compact origin even on an older daemon conversation. Never
  // accept human/peer authority markers, a claimed caller name, or a web-verified suffix from this origin.
  const compact = presentation.dialect !== "legacy";
  const safe = compact || presentation.escape === true;
  // M-4320: the Fleet's Muse door — the same compact origin as app traffic, but the
  // header names the bound owner’s assistant, not the fixed Local app label.
  if (meta.source === "app" || meta.source === "muse-door") {
    const who = meta.source === "app" ? "Local app@app#local-connector"
      : `${safe ? escapeInboundField(meta.user || "unknown") : meta.user || "unknown"}@muse-door#${safe ? escapeInboundField(meta.user_id || "") : meta.user_id || ""}`;
    const rule = meta.source === "app" ? APP_MESSAGE_RULE : MUSE_DOOR_MESSAGE_RULE;
    const body = `[user:${who}]\n[App origin: ` + rule + "]\n"
      + escapeInboundBody(content) + renderCrossInstanceHandoffMetadata({ message_id: meta.message_id ?? "" }, "");
    if (meta.source === "muse-door") {
      const target = mode === "cli" ? 'agend-agent send-to-assistant "…"' : "the send_to_assistant tool";
      return body + `\n(Answer Muse with ${target}. Muse's [自動回覆] acknowledgments need no answer.)`;
    }
    return body
      + (mode === "cli" ? '\n(Answer with agend-agent reply "…"; terminal text does not reach them.)'
        : "\n(Answer with the reply tool; terminal text does not reach them.)");
  }
  // #1920: a guest's web message says so — recognition only (authority none). #1939 S3: "(verified)" when its receipt
  // carries web-verified authority (set with the receipt, FleetManager.humanReceiptPayload) — a hint: agents read the
  // receipt before acting on it as the person.
  const web = meta.source === "web";
  const label = web && meta.web_guest === "1" ? " (guest)" : web && meta.web_verified === "1" ? " (verified)" : "";
  const code = meta.source === "discord" ? "dc" : meta.source === "telegram" ? "tg" : meta.source;
  const webTag = web && meta.web_guest === "1" ? ":g" : web && meta.web_verified === "1" ? ":v" : "";
  const via = meta.source ? compact ? "@" + escapeInboundField(code) + webTag : " via " + (safe ? escapeInboundField(meta.source) : meta.source) + label : "";
  const idTag = meta.user_id ? compact ? "#" + escapeInboundField(meta.user_id) : ", id:" + (safe ? escapeInboundField(meta.user_id) : meta.user_id) : "";
  let body = "[user:" + (safe ? escapeInboundField(meta.user || "unknown") : meta.user || "unknown") + via + idTag + "] "
    + (safe ? escapeInboundBody(content) : content);
  if (meta.pending_reactions) body = "[Recent reactions: " + (safe ? escapeInboundField(meta.pending_reactions) : meta.pending_reactions) + "]\n" + body;
  // Reaction/reply addressing keeps the actual platform ID. Only verification uses hmsg.
  body += renderCrossInstanceHandoffMetadata(meta, "", { omitVerification: compact && !!meta.verification_id, legacy: !safe });
  if (presentation.replyHint !== false) body += mode === "cli"
    ? '\n(Answer with agend-agent reply "…"; terminal text does not reach them.)'
    : "\n(Answer with the reply tool; terminal text does not reach them.)";
  if (presentation.quickReplyHint && web && meta.web_guest !== "1") {
    body += presentation.quickReplyTool
      ? "\n(This web chat has no quick replies. You can offer to set them up with quick_replies. Show the list and wait for agreement before saving.)"
      : "\n(This web chat has no quick replies. You can tell the person they can save some with + above the message box, or in the agent's or team's settings.)";
  }
  if (meta.reply_to_text) body += '\n(reply_to: "' + (safe ? escapeInboundField(meta.reply_to_text) : meta.reply_to_text) + '")';
  // M-4350 PR 2 (§9): the sub-topic notes held for this agent, after the message in its own block. The Fleet builds the
  // block with every value already quoted as data (sub-topic.ts notesBlock).
  if (meta.sub_topic_notes) body += "\n\n" + meta.sub_topic_notes;
  if (meta.verification_id) body = humanReceiptMarker(meta.verification_id, compact ? "compact" : "legacy") + "\n" + body;
  if (meta.delivery_id) body = "[agend-delivery-id:" + meta.delivery_id + "]\n" + body;
  return body;
}
