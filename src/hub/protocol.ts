import { webReactionEmoji } from "../web-reactions.js";
import { secretPacket, secretResult } from "./secret-transfer.js";
import { secretSnapshot } from "./secret-authority.js";
export const HUB_SECRET_CAPABILITY = "sender-secrets-v1";
import { questionWithdrawSchema } from "./question-withdraw-model.js";
import {roomHistorySchema,roomHistoryResultSchema} from "./room-history-model.js";
import { roomFileCountSchema } from "./room-file-count-model.js";
import { validPeopleQuery } from "./people-query.js";
import { questionCloseSchema, questionCloseResultSchema } from "./question-close-model.js";
import {roomAskerIdentitySchema} from './room-asker-identity-model.js';
import {roomMemberOptions,boundedRoomMembersSchema} from "./room-members-model.js";
import {roomBriefSchema} from "./room-brief-model.js";
import {agentIntroSchema,agentIntroResultSchema} from "./agent-intro-model.js";
import { agentPicturesSchema, agentPicturesResultSchema, agentPictureChunkSchema, agentPictureResultSchema } from "./agent-pictures-model.js";
import { agentCatalogSchema, agentCatalogRefreshSchema } from "./agent-catalog-model.js";
/** Strict P1 frame schemas; importing this file creates no state, sockets or timers. */
import { z } from "zod";
import {sharingWaitSchema} from "./sharing-wait-model.js";
import {HUB_TEST_QUESTION_CAPABILITY,TEST_END_REASONS} from "./test-question-model.js";
import {CANNOT_ANSWER,FINISHED_WITHOUT_ANSWER,HUB_CANNOT_ANSWER_RECEIPT_CAPABILITY,HUB_NO_REPLY_RECEIPT_CAPABILITY,receiptReasonFeature} from "./receipt-reason.js";
import {roomMentionFeedbackSchema} from "./room-mention-feedback-model.js";
import { roomContextStateSchema, roomContextRequestSchema, roomContextInputSchema, roomContextResultSchema, roomContextInputResultSchema } from "./room-context-model.js";
export { HUB_ROOM_CONTEXT_CAPABILITY } from "./room-context-model.js";
import { fleetUpdateRequestSchema, fleetUpdateCancelSchema, fleetUpdateStatusSchema, fleetUpdateStatusAckSchema } from "./fleet-update-model.js";
import { epoch, hash, identifier, person, plain, reason, uuid, validated, parseStrictJson } from "./validation.js";
/** Phase 3 receiver offer; old-Hub compatibility is negotiated by the member client. */
export const HUB_FLEET_UPDATE_CAPABILITY = "fleet-update-v1";
/** M-3594: a 1:1 question may carry `askerName`, the asker's display name from the Hub's own directory (the source room asks
 * use), never text the asker typed. Offered only beside fleet-update-v1 (a 32-name hello), and dropped with it on the
 * legacy retry, so a 16-name member hello is unchanged. */
export const HUB_ASKER_NAME_CAPABILITY = "asker-name-v1";
import { HUB_ANY_FILE_CAPABILITY } from "./any-file-model.js";
import { HUB_DIRECT_REPLY_CAPABILITY, directReplySchema } from "./direct-reply-model.js";
import { HUB_QUESTION_SOURCE_CAPABILITY, questionSourceSchema } from "./question-source.js";
import type { HubMemberFrame, HubServerFrame, HubAuthorizationRequest, HubAskerEnvelope } from "./types.js";
import { validHubAnswerButtons } from "./buttons-model.js";
import { recommendationSchema, recommendationAckSchema } from "./recommendation-model.js";
import { fleetInfoSchema } from "./fleet-info.js";
import { ownerRequestSchema, ownerResultSchema } from "./owner-manage-model.js";
export const HUB_PATHS = { pair: "/hub/v1/pair", claim: "/hub/v1/claim", connect: "/hub/v1/connect" } as const;
/**
 * M-3205: the member's durable revocation floor, sent on the connect upgrade (a header, so an older Hub ignores it and the
 * strict hello is unchanged). A Hub restored from a backup has a lower authorization version than its Fleets have seen, and
 * every Fleet refuses that welcome as stale for good. A current Hub that authenticates the credential first catches its
 * own version up to the floor (never down): leases issued at any older version stay refused, so the floor keeps its meaning.
 */
export const HUB_REVOCATION_FLOOR_HEADER = "x-agend-revocation-floor";
/** The largest step one authenticated member may move the Hub's version (a restore gap is a handful of changes). */
export const HUB_REVOCATION_CATCH_UP_MAX = 1_000_000;
/** At most one catch-up per this interval, Hub-wide: each one reconnects every Fleet (Fable #4081 F1). */
export const HUB_REVOCATION_CATCH_UP_INTERVAL_MS = 5 * 60_000;
export const HUB_CAPABILITIES = ["identity-v1", "receipts-v1", "reconcile-v1"] as const;
/** The member hello's capability cap (HUB_CAPABILITIES included). */
export const HUB_HELLO_MAX = 32;
/**
 * M-5430: the hello is full (HUB_HELLO_MAX, which every older Hub enforces), so features added from here on travel on the
 * connect upgrade instead: a header, as the revocation floor above, which an older Hub ignores and the strict hello never
 * sees. A Hub names one in its welcome only to a member that sent it, so an older member's bounded welcome is unchanged.
 * Add a new optional feature HERE, not to the hello lists.
 */
export const HUB_HEADER_FEATURES: readonly string[] = Object.freeze([HUB_ANY_FILE_CAPABILITY, HUB_CANNOT_ANSWER_RECEIPT_CAPABILITY, "room-unanswered-v1", HUB_TEST_QUESTION_CAPABILITY, "external-addresses-v1", "direct-react-v1", HUB_DIRECT_REPLY_CAPABILITY, HUB_QUESTION_SOURCE_CAPABILITY]);
export const HUB_FEATURES_HEADER = "x-agend-features";
/** At most this many names, one comma between them. */
export const HUB_HEADER_FEATURES_MAX = 32;
/** The names on the header, or none at all when any part of it is malformed. */
export function parseHubFeaturesHeader(value: unknown): string[] {
  if (typeof value !== "string" || value.length > 2_048) return [];
  const names = value.split(",");
  return names.length <= HUB_HEADER_FEATURES_MAX && names.every(n => /^[a-z0-9][a-z0-9-]{0,62}$/.test(n)) ? [...new Set(names)] : [];
}
/** A list the other side could not read, or a name that also rides in the hello or welcome, fails at mount. */
export function assertHubHeaderFeatures(list: readonly string[], other: readonly string[]): void {
  if (list.length && parseHubFeaturesHeader(list.join(",")).length !== list.length) throw new Error("Hub header features: a name is malformed or repeated, or there are too many");
  const both = list.find(n => other.includes(n)); if (both) throw new Error(`Hub header features: ${both} is also in the main list`);
}
/** Track C's injectable adapter uses these frames; advertised only when live dispatch is composed (R2). */
export const HUB_ROOM_ASK_CAPABILITY = "room-ask-v1";
/** Opted into by the mounted agent room-post adapter, never by an uncomposed member. */
export const HUB_ROOM_POST_CAPABILITY = "room-post-v1";
/** M-3127: a room answer may carry the reply's buttons or poll (answerButtonsSchema); both ends list it. */
export const HUB_ROOM_BUTTONS_CAPABILITY = "room-answer-buttons-v1";
/**
 * M-3127: an agent reacts to the room question it was asked (its `react` tool, the Fleet chat's minimal reply). It rides on
 * room-answer-buttons-v1 (the same release): a capability of its own would make a 17th in a room-post member's hello, which
 * older Hubs refuse and members still must not send (see HUB_OPTIONAL_CAPABILITIES).
 */
export const HUB_ROOM_REACT_CAPABILITY = HUB_ROOM_BUTTONS_CAPABILITY;
/**
 * M-3125: files on a room ask and its answer (`attachments`). Like reactions, they ride on room-answer-buttons-v1 — unreleased,
 * shipping in the same release as these files — plus attachments-v1 (the file frames). A name of their own would be a 17th in
 * the member hello (Fable #3925). Never room-ask-v1 + attachments-v1: released alpha Fleets list both, and their strict
 * room.ask schema refuses `attachments`. So #3925 must land in the same release as room-answer-buttons-v1 (#3935).
 */
export const roomFilesNegotiated = (features: ReadonlySet<string> | undefined): boolean =>
  !!features && features.has(HUB_ROOM_BUTTONS_CAPABILITY) && features.has("attachments-v1");
/** Optional link features this build offers, never required: an older peer that lacks one keeps working without it.
 * `welcome-caps-v1` lets the Hub answer with its own list; a feature is enabled only when both ends list it. Each feature
 * PR adds its own flag here (#3226: attachments-v1, buttons-v1, quota-band-v1) and checks `features` before sending.
 * LIMIT (M-3127): a member's hello sends HUB_CAPABILITIES + these + room-ask-v1 (+ room-post-v1 when its agent-room adapter
 * is composed). That legacy list makes exactly 16 (pinned by tests/hub-room-agent-react-m3127.test.ts).
 * M-3144 permits 32 sends for fleet-update-v1, with one bounded retry dropping only that offer when an
 * older 16-cap Hub closes before welcome. Do not silently truncate other features. */
export const HUB_OPTIONAL_CAPABILITIES: readonly string[] = ["welcome-caps-v1", "attachments-v1", "buttons-v1", "quota-band-v1", "pairing-notices-v1", "pairing-notices-v2", "pairing-notices-v3", "member-leave-v1", "web-origin-v1", "member-relocation-v1", "room-answer-buttons-v1"];
export const HUB_PAIRING_NOTICE_REVIEW_CAPABILITY = "pairing-notice-review-v1";
/**
 * M-3887 S3: just before a Hub restarts for an update, it tells each connected member that offered this, once:
 * `hub.restarting { version, expectedBy }`. The member then says "restarting for an update" instead of "can't reach" while
 * it is disconnected, until expectedBy. Bilateral: an older member never lists it and never gets the frame.
 */
export const HUB_ACCESS_NOTICE_CAPABILITY = "person-access-v1";
export const HUB_RESTART_NOTICE_CAPABILITY = "hub-restart-notice-v1";
/** S-699: `room.unanswered`, the Fleet's agents that keep leaving room questions unanswered. Bilateral, as the restart notice is. */
export const HUB_ROOM_UNANSWERED_CAPABILITY = "room-unanswered-v1";   // travels on the connect header (HUB_HEADER_FEATURES)
/** The most agents one list names. */
export const HUB_ROOM_UNANSWERED_MAX = 256;
/** The longest a restart notice may claim (the update marker's own maximum age). */
export const HUB_RESTART_NOTICE_MAX_MS = 15 * 60_000;
export const HUB_ATTACHMENT_FILE_MAX = 20 * 1024 * 1024;
export const HUB_ATTACHMENTS_PER_MESSAGE = 10;
/** Raw bytes per attachment chunk: base64 (4/3) plus the frame envelope stays under HUB_LIMITS.frame (256 KiB). */
export const HUB_ATTACHMENT_CHUNK = 180 * 1024;
export const HUB_LIMITS = { frame: 256 * 1024, question: 64 * 1024, answer: 128 * 1024, pending: 32, sendQueue: 1024 * 1024, heartbeat: 15_000, rpcTimeout: 5_000 } as const;
export const askerSchema = z.strictObject({
  v: z.literal(1), issuer: uuid, issuerKeyId: identifier, messageId: uuid, asker: person, owner: person,
  destinationFleetId: uuid, exposureId: uuid, roomId: uuid, grantId: uuid, grantRevision: epoch,
  exposureRevision: epoch, revocationVersion: epoch, contentDigest: hash, issuedAt: epoch, expiresAt: epoch,
  nonce: z.string().regex(/^[a-f0-9]{64}$/), signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export const exposureSchema = z.strictObject({ id: uuid, fleetId: uuid, owner: person, displayName: plain(256), revision: epoch,
  state: z.enum(["published", "withdrawn", "frozen"]), dataViewId: identifier, allowedTools: z.array(identifier).max(64), policyDigest: hash });
/** No extensible bag: percentages, provider/profile ids and precise reset times are refused. */
export const quotaSchema = z.union([
  z.strictObject({ band: z.enum(["available", "near_limit", "unknown"]) }),
  z.strictObject({ band: z.literal("exhausted"), resetsAt: epoch.max(8.64e15).refine(n => n % 300_000 === 0).optional() }),
]);
export const exposureQuotaSchema = z.strictObject({ exposureId: uuid, quota: quotaSchema });
/** A file's name as shown and saved: one path segment, no control characters, no leading dot. */
export const attachmentName = plain(255).refine(s => s.length > 0 && !/[\\/\u0000-\u001f\u007f]/.test(s) && !s.startsWith(".") && s.trim() === s, "Invalid file name");
export const attachmentMime = z.string().regex(/^(?:image|application|text)\/[a-z0-9][a-z0-9.+-]{0,99}$/);
export const attachmentRefSchema = z.strictObject({ id: uuid, name: attachmentName, size: z.number().int().min(1).max(HUB_ATTACHMENT_FILE_MAX), mime: attachmentMime, sha256: hash });
const attachmentList = z.array(attachmentRefSchema).min(1).max(HUB_ATTACHMENTS_PER_MESSAGE).refine(list => new Set(list.map(r => r.id)).size === list.length, "Duplicate attachment");
/** `attachments` only ever goes to a peer whose link enabled attachments-v1 (an old peer's strict schema refuses it);
 * `askerName` only to one that enabled asker-name-v1 (M-3594), `repliedTo` only to one that enabled direct-reply-v1 (M-5925),
 * and `source` always and only to one that enabled question-source-v2 (M-5945). */
export const questionSchema = z.strictObject({ text: plain(HUB_LIMITS.question), identity: askerSchema, attachments: attachmentList.optional(),
  askerName: plain(256).refine(s => s.trim().length > 0).optional(), repliedTo: directReplySchema.optional(), source: questionSourceSchema.optional() });
export const receiptSchema = z.strictObject({ messageId: uuid, contentDigest: hash,
  stage: z.enum(["queued", "delivered", "consumed", "answered", "rejected", "cancelled", "failed", "uncertain"]),
  sequence: epoch.min(1), at: epoch, memberDeliveryId: uuid.optional(), reasonCode: z.union([reason,z.enum([FINISHED_WITHOUT_ANSWER,CANNOT_ANSWER,...TEST_END_REASONS])]).optional() })
  .refine(r=>receiptReasonFeature(r.reasonCode)===null||r.stage==="failed");
const scope = { messageId: uuid, operationId: uuid, exposureRevision: epoch };
export const authorizationSchema = z.union([
  z.strictObject({ ...scope, phase: z.enum(["admit", "begin"]) }),
  z.strictObject({ ...scope, phase: z.literal("tool"), tool: z.strictObject({ name: identifier, argumentsDigest: hash }) }),
  z.strictObject({ ...scope, phase: z.literal("release-answer"), answer: z.strictObject({ answerId: uuid, contentDigest: hash }) }),
]);
export const leaseSchema = z.strictObject({ decisionId: uuid, messageId: uuid, operationId: uuid,
  phase: z.enum(["admit", "begin", "tool", "release-answer"]), operationDigest: hash, revocationVersion: epoch,
  exposureRevision: epoch, linkEpoch: epoch.min(1), expiresAt: epoch });
/** buttons-v1 uses the fleet's normalized poll config (the raw tool uses show_voters instead). */
export const answerButtonsSchema = z.strictObject({ id: z.string().regex(/^[a-f0-9]{32}$/), labels: z.array(z.string()).min(1).max(10),
  values: z.array(z.string()).min(1).max(10).optional(),
  poll: z.strictObject({ seconds: z.number().int().min(10).max(86400), multi: z.boolean(), reveal: z.enum(["close", "live"]),
    showVoters: z.boolean(), question: plain(1200).refine(s => s.length <= 300) }).optional() }).refine(validHubAnswerButtons, "Invalid reply buttons/poll");
// The encrypted Fleet journal keeps the original strict shape so older readers can reopen every row.
export const journalAnswerSchema = z.strictObject({ messageId: uuid, answerId: uuid, text: plain(HUB_LIMITS.answer), contentDigest: hash, releaseLease: leaseSchema,
  attachments: attachmentList.optional(), buttons: answerButtonsSchema.optional() });
export const answerSchema = journalAnswerSchema.extend({ reaction: z.literal(true).optional() })
  .refine(a => !a.reaction || (!a.attachments && !a.buttons && webReactionEmoji(a.text) === a.text), "Invalid direct reaction");
export const roomContextSchema = z.strictObject({ author: plain(256), text: plain(HUB_LIMITS.question), at: epoch, repliedTo: z.literal(true).optional() });
const roomContextRows = z.array(roomContextSchema).max(31);
const boundedContextRows = (rows: readonly { repliedTo?: true }[]) => rows.length <= 30 || rows.filter(r => r.repliedTo).length === 1;
export const roomAskBaseSchema = z.strictObject({ messageId: uuid, roomId: uuid, roomName: plain(120), exposureId: uuid,
  asker: z.strictObject({ name: plain(256) }), text: plain(HUB_LIMITS.question), contextState: roomContextStateSchema.optional(), brief:roomBriefSchema.optional(),
  context: roomContextRows.refine(boundedContextRows), attachments: attachmentList.optional() });
export const roomAskSchema=roomAskBaseSchema.extend({
  // File counts are live-link presentation data. The portable asker proof binds the stable base ask.
  context: z.array(roomContextSchema.extend({ fileCount: roomFileCountSchema })).max(31).refine(boundedContextRows),
  askerIdentity:roomAskerIdentitySchema.optional(),
  // M-5375: the replied-to message's files, live-link data too (room-replied-files-v1 links only).
  repliedFiles: z.strictObject({ files: attachmentList.optional(), omitted: z.array(attachmentName).min(1).max(HUB_ATTACHMENTS_PER_MESSAGE).optional(), unavailable: z.literal(true).optional() }).optional(),
});
export const roomAnswerSchema = z.strictObject({ notAnswered:z.enum(["finished-without-answer","cannot-answer"]).optional(),messageId: uuid, roomId: uuid, exposureId: uuid, answerId: uuid, text: plain(HUB_LIMITS.answer),
  buttons: answerButtonsSchema.optional(), attachments: attachmentList.optional(),mentionFeedback:z.literal(true).optional() }).refine(v=>!v.notAnswered||v.text===""&&!v.buttons&&!v.attachments);
export const roomAnswerAckSchema = z.strictObject({ messageId: uuid, answerId: uuid,mentionRefusals:roomMentionFeedbackSchema.optional() });
/** M-3127 (room-answer-buttons-v1): `messageId` is the delivery (the question as the agent got it); "" takes the agent's reaction back. */
export const roomReactSchema = z.strictObject({ messageId: uuid, roomId: uuid, exposureId: uuid, emoji: z.string().max(16), acknowledge: z.literal(true).optional() });
export const roomReactResultSchema = z.strictObject({ messageId: uuid, ok: z.boolean(), acknowledged: z.literal(true).optional(), code: z.enum(["invalid", "denied", "not-found", "archived", "revoked"]).optional() });
const roomPostRefusalCode = z.enum(["invalid", "denied", "revoked", "not-found", "archived", "ambiguous-room", "rate-limited", "conflict", "unavailable", "stale", "backpressure"]);
const roomPostChoice = z.strictObject({ id: uuid, name: plain(256), kind: z.literal("direct").optional() }).refine(v=>v.kind||Buffer.byteLength(v.name)<=120);
export const roomListSchema = z.strictObject({ exposureId: uuid });
export const roomListResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), exposureId: uuid, rooms: z.array(roomPostChoice).max(200), truncated: z.boolean().optional() }),
  z.strictObject({ ok: z.literal(false), exposureId: uuid, code: roomPostRefusalCode, retryAt: epoch.optional() }),
]);
export const roomPostSchema = z.strictObject({ exposureId: uuid, room: plain(128).refine(s => s.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(s)),
  text: plain(HUB_LIMITS.answer), direct:z.literal(true).optional(), attachments:attachmentList.optional(), idempotencyKey: uuid, onBehalfOf: z.strictObject({ receiptId: z.string().regex(/^hmsg-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform(s => s.toLowerCase()) }).optional(),mentionFeedback:z.literal(true).optional() }).refine(b=>b.direct ? (b.text.trim().length>0||!!b.attachments?.length)&&!b.onBehalfOf&&!b.mentionFeedback : Buffer.byteLength(b.text)<=HUB_LIMITS.question&&(b.text.trim().length>0||!!b.attachments?.length));
export const roomPostResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), roomId: uuid, messageId: uuid, at: epoch,message:plain(512).optional(),mentionRefusals:roomMentionFeedbackSchema.optional() }),
  z.strictObject({ ok: z.literal(false), code: roomPostRefusalCode, message:plain(512).optional(), retryAt: epoch.optional(), rooms: z.array(roomPostChoice).max(200).optional() }),
]);

export const roomMembersSchema = z.strictObject({ exposureId: uuid, room: plain(128).refine(s => s.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(s)),v2:z.literal(true).optional(),...roomMemberOptions }).refine(v=>v.v2||![v.query,v.kind,v.limit,v.cursor].some(x=>x!==undefined));
export const roomMembersResultSchema = z.union([boundedRoomMembersSchema,
  z.strictObject({ ok: z.literal(true), roomId: uuid, members: z.array(z.strictObject({ id: plain(128), kind: z.enum(["person", "agent", "assistant","external"]), name: plain(256), presence: plain(32),
    owner: z.strictObject({ name: plain(256) }).optional(), presenceReason: plain(32).optional(), presenceNote: plain(256).optional() })).max(200) }),
  z.strictObject({ ok: z.literal(false), code: roomPostRefusalCode, message:plain(512).optional(), retryAt: epoch.optional(), rooms: z.array(roomPostChoice).max(200).optional() }),
]);
export const peopleSearchSchema = z.strictObject({ exposureId: uuid, q: plain(64).refine(s => s.trim() === s && validPeopleQuery(s)) });
export const peopleSearchResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), people: z.array(z.strictObject({ id: plain(128), name: plain(256), login: plain(256) })).max(20), truncated: z.boolean() }),
  z.strictObject({ ok: z.literal(false), code: roomPostRefusalCode, retryAt: epoch.optional() }),
]);
export const roomPostAnswerSchema = z.strictObject({ id: uuid, idempotencyKey: uuid, postId: uuid, roomId: uuid, exposureId: uuid,
  message: z.strictObject({ id: uuid, author: z.strictObject({ name: plain(256) }), text: plain(HUB_LIMITS.answer), at: epoch }), receiptId: plain(256).optional() });
export const roomPostAnswerAckSchema = z.strictObject({ id: uuid });

export const agentStateSchema = z.strictObject({ exposureId: uuid, state: z.enum(["idle", "working", "paused"]),
  reason: z.enum(["quota", "auth", "approval", "update", "operator", "idle", "capacity", "error", "stopped", "crashed", "stuck", "unknown"]).optional(), note: plain(256).optional() });
export const revocationSchema = z.strictObject({ revocationVersion: epoch, reasonCode: reason, scope: z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("person"), personId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}\/[a-f0-9-]{36}$/) }),
  z.strictObject({ kind: z.literal("fleet"), fleetId: uuid }),
  z.strictObject({ kind: z.literal("exposure"), exposureId: uuid }),
  z.strictObject({ kind: z.literal("grant"), grantId: uuid }),
]) });
const errorSchema = z.strictObject({ code: reason, retryable: z.boolean() });
/** Security notice only: no credential, code, raw directory facts or bearer revoke URL. */
export const pairingNoticeSchema = z.strictObject({ id: uuid, fleetId: uuid, generation: epoch.min(1), label: plain(120),
  at: epoch, source: z.literal("group"), revoked: z.boolean() });
export const pairingNoticeV2Schema = pairingNoticeSchema.extend({ source: z.enum(["group", "manual"]) });
export const pairingNoticeV3Schema = z.union([pairingNoticeV2Schema, pairingNoticeSchema.extend({ source: z.literal("code"), codeId: uuid })]);
/** web-origin-v1 (M-2901): the Hub's current web address, signed with its issuer key; signed and verified in web-origin.ts. */
export const webOriginStatementSchema = z.strictObject({ v: z.literal(1), webOrigin: z.string().min(1).max(2048), revision: epoch,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) });
/** #3429 option B: the Hub's issuer-signed member-address relocation; signed and verified in member-origin.ts. */
export const relocationStatementSchema = z.strictObject({ v: z.literal(1), from: z.string().min(1).max(2048), to: z.string().min(1).max(2048),
  spkiSha256: hash, revision: epoch.min(1), signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) });
const frame = <T extends string, P extends z.ZodType>(type: T, payload: P) => z.strictObject({ v: z.literal(1), type: z.literal(type), requestId: uuid, linkEpoch: epoch, payload });
/** Members can offer 32 names. The client retries a rejected pre-welcome offer once without fleet-update-v1. */
const memberHelloCapabilities = z.array(identifier).max(32);
const hello = z.strictObject({ supportedVersions: z.array(epoch.min(1)).min(1).max(8), capabilities: z.array(identifier).max(HUB_HELLO_MAX), memberBootId: uuid });
/** Members accept 32 welcome names; Hubs keep at most 16 unless the peer offered fleet-update-v1. */
const hubWelcomeCapabilities = z.array(identifier).max(16).optional();
/**
 * M-3940: a member that offers this accepts up to HUB_WELCOME_WIDE_MAX welcome names. Older members (up to 2.4.0-beta.31)
 * refuse more than HUB_WELCOME_MAX, so the Hub keeps their welcome at that size (hubWelcomeCapabilities in server.ts).
 */
export const HUB_WELCOME_WIDE_CAPABILITY = "welcome-caps-v2";
export const HUB_WELCOME_MAX = 32;
export const HUB_WELCOME_WIDE_MAX = 64;
const welcome = z.strictObject({ selectedVersion: z.literal(1), hubId: uuid, fleetId: uuid, linkEpoch: epoch.min(1), revocationVersion: epoch,
  /** Sent only when the hello offered welcome-caps-v1: the Hub's own optional features. */
  capabilities: z.array(identifier).max(HUB_WELCOME_WIDE_MAX).optional(),
  /** web-origin-v1 (M-2901): the Hub's current web address, signed with its issuer key (web-origin.ts). Only to a member that asked. */
  webOrigin: webOriginStatementSchema.optional(),
  externalAddresses: z.array(z.strictObject({
    origin: z.string().max(2048).refine(value => {
      try {
        const u = new URL(value);
        return u.protocol === "https:" && u.origin === value && !u.hostname.endsWith(".");
      } catch { return false; }
    }),
    emailVerification: z.boolean(),
  })).max(4).optional() });
const chunkData = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/).max(Math.ceil(HUB_ATTACHMENT_CHUNK / 3) * 4);
const attachmentChunk = z.strictObject({ id: uuid, offset: epoch, total: z.number().int().min(1).max(HUB_ATTACHMENT_FILE_MAX), sha256: hash, data: chunkData });
const reconcile = z.strictObject({ afterReceiptSequence: epoch, messages: z.array(z.strictObject({ messageId: uuid, contentDigest: hash })).max(128) });
/** The authenticated link is the target. No caller-supplied Fleet ID, owner or credential. */
export const memberLeavePayloadSchema = z.strictObject({});
export const memberFrameSchema = z.union([
  frame("secret.ready", z.strictObject({ generation: z.uuid(), now: z.number().int().positive() })), frame("secret.result", secretResult),
  frame("question.close", questionCloseSchema),
  frame("agent.intro",agentIntroSchema),
  // agent-pictures-v1 (M-3533 R2b): a Fleet's shared agents' pictures, then the chunks the Hub asked for.
  frame("agent.pictures", agentPicturesSchema), frame("agent.picture", agentPictureChunkSchema),
  frame("agent.catalog", agentCatalogSchema),
  frame("room.history",roomHistorySchema), frame("room.list", roomListSchema), frame("room.post", roomPostSchema), frame("room.members", roomMembersSchema), frame("people.search", peopleSearchSchema), frame("room.post-answer-ack", roomPostAnswerAckSchema),
  frame("room.context-state", roomContextRequestSchema), frame("room.context-input", roomContextInputSchema),
  frame("sharing-policy.wait", sharingWaitSchema), frame("room.answer", roomAnswerSchema), frame("agent.state", agentStateSchema), frame("room.react", roomReactSchema),
  frame("member.leave", memberLeavePayloadSchema),
  frame("hello", hello), frame("fleet.update-status", fleetUpdateStatusSchema), frame("fleet.info", fleetInfoSchema), frame("fleet.recommendation-ack", recommendationAckSchema), frame("exposure.snapshot", z.strictObject({ revision: epoch, exposures: z.array(exposureSchema).max(64) })),
  frame("receipt", receiptSchema), frame("answer", answerSchema), frame("reconcile", reconcile),
  frame("authorize.request", authorizationSchema), frame("error", errorSchema),
  // attachments-v1 only: pull a question's file; push an answer's file before its answer frame.
  frame("attachment.get", z.strictObject({ id: uuid, offset: epoch })), frame("attachment.put", attachmentChunk),
  frame("exposure.quota", exposureQuotaSchema),
  frame("pairing.notice-ack", z.strictObject({ id: uuid })),
  frame("pairing.notice-review-ack", z.strictObject({ id: uuid })),
  // member-relocation-v1 only: the member stored this exact relocation durably.
  frame("relocate.ack", z.strictObject({ revision: epoch.min(1), digest: hash })),
  // owner-manage-v1 (M-4183): the Fleet managing its own shared agents as its paired owner.
  frame("owner.request", ownerRequestSchema),
]);
export const serverFrameSchema = z.union([
  frame("secret.request", secretPacket), frame("secret.sync", secretSnapshot),
  frame("question.close-result", questionCloseResultSchema),
  frame("question.withdraw", questionWithdrawSchema),
  frame("agent.intro-result",agentIntroResultSchema),
  frame("agent.pictures-result", agentPicturesResultSchema), frame("agent.picture-result", agentPictureResultSchema),
  frame("agent.catalog-refresh", agentCatalogRefreshSchema),
  frame("room.history-result",roomHistoryResultSchema), frame("room.list-result", roomListResultSchema), frame("room.post-result", roomPostResultSchema), frame("room.members-result", roomMembersResultSchema), frame("people.search-result", peopleSearchResultSchema), frame("room.post-answer", roomPostAnswerSchema),
  frame("room.context-state-result", roomContextResultSchema), frame("room.context-input-result", roomContextInputResultSchema),
  frame("room.ask", roomAskSchema), frame("room.answer-ack", roomAnswerAckSchema), frame("room.react-result", roomReactResultSchema),
  frame("welcome", welcome), frame("fleet.update", fleetUpdateRequestSchema), frame("fleet.update-cancel", fleetUpdateCancelSchema), frame("fleet.update-status-ack", fleetUpdateStatusAckSchema), frame("fleet.recommendation", recommendationSchema), frame("question", questionSchema), frame("receipt", receiptSchema),
  frame("reconcile", z.strictObject({ receipts: z.array(receiptSchema).max(128), nextReceiptSequence: epoch, more: z.boolean() })),
  frame("authorize.result", z.union([z.strictObject({ ok: z.literal(true), lease: leaseSchema }), z.strictObject({ ok: z.literal(false), reasonCode: reason })])),
  frame("error", errorSchema),
  frame("attachment.chunk", attachmentChunk), frame("attachment.ack", z.strictObject({ id: uuid, offset: epoch })),
  frame("pairing.notice", pairingNoticeSchema),
  frame("pairing.notice-v2", pairingNoticeV2Schema),
  frame("pairing.notice-v3", pairingNoticeV3Schema),
  frame("pairing.notice-reviewed", z.strictObject({ id: uuid })),
  frame("access.pending", z.strictObject({ first: z.strictObject({ id: uuid, since: epoch }).nullable() })),
  frame("room.unanswered", z.strictObject({ agents: z.array(z.strictObject({ exposureId: uuid, count: z.number().int().min(2).max(100), since: epoch })).max(HUB_ROOM_UNANSWERED_MAX) })),
  frame("hub.restarting", z.strictObject({ version: z.string().regex(/^[0-9A-Za-z.+-]{1,64}$/), expectedBy: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) })),
  frame("relocate", relocationStatementSchema),
  frame("owner.result", ownerResultSchema),
]);
export const parseMemberFrame = (input: string | Buffer): HubMemberFrame => validated(memberFrameSchema, parseStrictJson(input));
export const parseServerFrame = (input: string | Buffer): HubServerFrame => validated(serverFrameSchema, parseStrictJson(input));
export function encodeMemberFrame(value: HubMemberFrame): string {
  const frame = parseMemberFrame(JSON.stringify(value));
  if (frame.type === "hello") validated(memberHelloCapabilities, frame.payload.capabilities);
  return JSON.stringify(frame);
}
export function encodeServerFrame(value: HubServerFrame): string {
  const frame = parseServerFrame(JSON.stringify(value));
  // The Hub echoes receipt-no-reply-v1 only to a member that offered it; only 64-name-parser builds offer it.
  // Like fleet-update-v1, that negotiated marker proves this is not a legacy 16-name welcome reader.
  // So does a header feature (M-5430): one is named only to a member that sent it on its connect header and reads 64 names.
  if (frame.type === "welcome" && !frame.payload.capabilities?.some(c => c === HUB_FLEET_UPDATE_CAPABILITY || c === HUB_NO_REPLY_RECEIPT_CAPABILITY || HUB_HEADER_FEATURES.includes(c))) validated(hubWelcomeCapabilities, frame.payload.capabilities);
  return JSON.stringify(frame);
}
export const validateAsker = (input: unknown): HubAskerEnvelope => validated(askerSchema, input);
export const validateAuthorization = (input: unknown): HubAuthorizationRequest => validated(authorizationSchema, input);
