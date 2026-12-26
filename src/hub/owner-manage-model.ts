/**
 * M-4183 S-317 (design docs/design/hub-owner-management-in-fleet.md §5): `owner-manage-v1`, a Fleet managing its own
 * shared agents on the Hub as its paired owner. One request/result pair; `op` is a closed enum and `input` its own
 * strict schema. The Hub offers the capability in its welcome; a member opts in by sending its first `owner.request`
 * (the no-slot pattern of agent-catalog-v1). Importing this file creates no state.
 */
import { z } from "zod";
import { epoch, hash, person, plain, uuid } from "./validation.js";
import { validPeopleQuery } from "./people-query.js";
import { resolveEntries } from "./people-entries.js";
import { hubTestViewSchema } from "./test-question-model.js";

export const HUB_OWNER_MANAGE_CAPABILITY = "owner-manage-v1";
/** A reply's serialized bound: pages stop adding rows before the next would pass it (the frame limit is 256 KiB). */
export const OWNER_PAGE_BYTES = 192 * 1024;
export const OWNER_VIEW_PAGE = 64;
export const OWNER_GRANTS_PAGE = 100;
export const OWNER_ROOMS_PAGE = 100;
export const OWNER_ACTIVITY_ROWS = 20;
export const OWNER_PREVIEW_NAMES = 100;
/** The link RPC timeout is 5 s; a group grant re-resolves a DN against the directory, so owner frames get 20 s. */
export const OWNER_REQUEST_TIMEOUT_MS = 20_000;
/** G10: how long a write's recorded result answers a replay. */
export const OWNER_REPLAY_MS = 24 * 60 * 60_000;
export const OWNER_GRANT_MAX_DAYS = 90;

const text = z.string().min(1).max(1024).regex(/^[^\u0000-\u001f\u007f]+$/);
const cursor = z.string().regex(/^[A-Za-z0-9_-]{1,700}$/);
const days = z.number().int().min(1).max(OWNER_GRANT_MAX_DAYS);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** The browser's grant subject, unchanged (catalog.ts uses this very schema): a GUID-bound group always carries its DN. */
export const grantSubjectSchema = z.union([
  z.strictObject({ kind: z.literal("person"), person }),
  z.strictObject({ kind: z.literal("group"), group: person.extend({ objectId: uuid }), includeNested: z.boolean().optional(), dn: z.string().min(1).max(1024).regex(/^[^\u0000-\u001f\u007f]+$/) }),
  z.strictObject({ kind: z.literal("team"), teamId: uuid }),
]);

const searchInput = z.strictObject({ exposureId: uuid, exposureRevision: epoch, kind: z.enum(["person", "group", "team"]),
  q: text.max(64).refine(s => s === s.trim() && validPeopleQuery(s)).optional(), entries: resolveEntries.optional() })
  .refine(v => (v.q === undefined) !== (v.entries === undefined) && (v.entries === undefined || v.kind === "person"));

const reads = {
  view: z.strictObject({ cursor: cursor.optional() }),
  detail: z.strictObject({ exposureId: uuid }),
  grants: z.strictObject({ exposureId: uuid, cursor: cursor.optional() }),
  search: searchInput,
  "grant-preview": z.strictObject({ exposureId: uuid, exposureRevision: epoch, subject: grantSubjectSchema, days }),
  "previous-view": z.strictObject({ exposureId: uuid }),
  activity: z.strictObject({ exposureId: uuid }),
  rooms: z.strictObject({ exposureId: uuid, cursor: cursor.optional() }),
} as const;
const writes = {
  /** As the browser sends it: a person also carries the login the search returned (the Hub resolves it again). */
  grant: z.strictObject({ exposureId: uuid, exposureRevision: epoch, subject: grantSubjectSchema, days, previewDigest: hash.optional(),
    login: z.string().trim().min(1).max(256).optional() }).refine(v => v.subject.kind !== "person" || !!v.login),
  extend: z.strictObject({ grantId: uuid, revision, days }),
  revoke: z.strictObject({ grantId: uuid, revision }),
  sharing: z.strictObject({ exposureId: uuid, revision: epoch, sharingEpoch: epoch, paused: z.boolean() }),
  "previous-use": z.strictObject({ exposureId: uuid, revision, digest: hash }),
  intro: z.strictObject({ exposureId: uuid, revision: epoch, text: z.string().max(4096) }),
  quota: z.strictObject({ exposureId: uuid, revision: epoch, visible: z.boolean() }),
  "room-discovery": z.strictObject({ exposureId: uuid, exposureRevision: revision, ifRevision: epoch, findable: z.boolean() }),
  "room-remove": z.strictObject({ exposureId: uuid, roomId: uuid }),
  /** #5946 (only with test-question-v1): ask this agent one test question. after "policy": its owner has just saved a
   * sharing policy, so the first test runs now if that is what it waited for; nothing otherwise. */
  test: z.strictObject({ exposureId: uuid, after: z.literal("policy").optional() }),
} as const;
export type OwnerReadOp = keyof typeof reads;
export type OwnerWriteOp = keyof typeof writes;
export type OwnerOp = OwnerReadOp | OwnerWriteOp;
export const OWNER_WRITE_OPS: readonly OwnerWriteOp[] = Object.freeze(Object.keys(writes) as OwnerWriteOp[]);
export const isOwnerWrite = (op: OwnerOp): op is OwnerWriteOp => (OWNER_WRITE_OPS as readonly string[]).includes(op);

/** Advisory label of the acting Fleet session: never identity, never stored on the Hub. */
const actor = plain(256).optional();
const readRequest = <O extends OwnerReadOp>(op: O) => z.strictObject({ op: z.literal(op), input: reads[op], actor });
const writeRequest = <O extends OwnerWriteOp>(op: O) => z.strictObject({ op: z.literal(op), input: writes[op], operationId: uuid, actor });
export const ownerRequestSchema = z.discriminatedUnion("op", [
  readRequest("view"), readRequest("detail"), readRequest("grants"), readRequest("search"), readRequest("grant-preview"),
  readRequest("previous-view"), readRequest("activity"), readRequest("rooms"),
  writeRequest("grant"), writeRequest("extend"), writeRequest("revoke"), writeRequest("sharing"), writeRequest("previous-use"),
  writeRequest("intro"), writeRequest("quota"), writeRequest("room-discovery"), writeRequest("room-remove"), writeRequest("test"),
]);
export type HubOwnerRequest = z.infer<typeof ownerRequestSchema>;

// Values. Each op's answer has its own strict shape, so a member reads only what this protocol names.
const name = plain(256);
const exposureState = z.enum(["published", "paused", "frozen", "withdrawn"]);
export const ownerSummarySchema = z.strictObject({ id: uuid, revision: epoch, displayName: name, state: exposureState, sharingEpoch: epoch,
  grantCount: z.number().int().min(0), earliestExpiry: epoch.nullable(), quotaVisible: z.boolean(),
  findable: z.strictObject({ on: z.boolean(), available: z.boolean(), revision: epoch }), previousList: z.boolean(),
  /** #5946: its last test question, only to a Fleet with test-question-v1. */
  test: hubTestViewSchema.optional(),
  /** #5946: its automatic test is to be told (after "policy") when the agent has a sharing policy. */
  testAfterPolicy: z.literal(true).optional() });
export const ownerGrantSchema = z.strictObject({ id: uuid, revision: epoch, expiresAt: epoch, expired: z.boolean(), approvedAt: epoch,
  subject: z.union([
    z.strictObject({ kind: z.literal("person"), person, name, login: name }),
    z.strictObject({ kind: z.literal("team"), teamId: uuid, name }),
    z.strictObject({ kind: z.literal("group"), group: person.extend({ objectId: uuid }), name: plain(1024), includeNested: z.literal(true).optional() }),
  ]) });
const page = { cursor: cursor.optional() };
const searchValue = z.union([
  z.strictObject({ ok: z.literal(true), accountUnavailable: z.literal(true).optional(), people: z.array(z.strictObject({ fromDirectory: z.literal(true).optional(), person, login: name, displayName: name })).max(20), truncated: z.boolean() }),
  z.strictObject({ ok: z.literal(true), groups: z.array(z.strictObject({ objectId: uuid, cn: name, dn: plain(1024) })).max(20), truncated: z.boolean() }),
  z.strictObject({ ok: z.literal(true), teams: z.array(z.strictObject({ id: uuid, name, people: z.number().int().min(1).max(200) })).max(20), truncated: z.boolean() }),
  z.strictObject({ ok: z.literal(true), resolved: z.array(z.strictObject({ accountUnavailable: z.literal(true).optional(), entry: z.string().max(256), match: z.enum(["exact", "possible", "choose", "none"]),
    candidates: z.array(z.strictObject({ fromDirectory: z.literal(true).optional(), person, login: name, displayName: name })).max(10) })).max(50),
    /** The entries at the end of the pasted list left out to keep the reply within OWNER_PAGE_BYTES: send them again. */
    remaining: z.number().int().min(1).max(50).optional() }),
  z.strictObject({ ok: z.literal(true), resolved: z.null(), reason: z.literal("people-search-off") }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(["limited", "unsupported", "unknown"]) }),
]);
const values = {
  view: z.strictObject({ exposures: z.array(ownerSummarySchema).max(OWNER_VIEW_PAGE), ...page, canGrantGroups: z.boolean(), ownerName: name }),
  detail: z.strictObject({ exposure: ownerSummarySchema, intro: z.strictObject({ text: z.string().max(4096), by: z.enum(["default", "agent", "owner"]) }).nullable(),
    grants: z.array(ownerGrantSchema).max(OWNER_GRANTS_PAGE), ...page }),
  grants: z.strictObject({ grants: z.array(ownerGrantSchema).max(OWNER_GRANTS_PAGE), ...page }),
  search: searchValue,
  /** A group's preview names at most 100 gained and 100 lost people (a group can hold thousands); the counts are exact. */
  "grant-preview": z.strictObject({ digest: hash, gainedCount: z.number().int().min(0), lostCount: z.number().int().min(0),
    gained: z.array(z.strictObject({ id: plain(128), name })).max(OWNER_PREVIEW_NAMES), lost: z.array(z.strictObject({ id: plain(128), name })).max(OWNER_PREVIEW_NAMES) }),
  "previous-view": z.strictObject({ exposureId: uuid, revision: epoch, previous: z.strictObject({ digest: hash, expiresAt: epoch, count: z.number().int().min(1),
    groupCount: z.number().int().min(0) }).nullable() }),
  activity: z.strictObject({ activity: z.array(z.strictObject({ askerName: plain(600), askedAt: epoch, stage: z.string().max(32) })).max(OWNER_ACTIVITY_ROWS) }),
  rooms: z.strictObject({ rooms: z.array(z.strictObject({ id: uuid, name: plain(256), people: z.number().int().min(0) })).max(OWNER_ROOMS_PAGE), ...page }),
  grant: z.strictObject({ grantId: uuid, revision: epoch, expiresAt: epoch }),
  extend: z.strictObject({ grantId: uuid, revision: epoch, expiresAt: epoch }),
  revoke: z.strictObject({}),
  sharing: z.strictObject({}),
  "previous-use": z.strictObject({ count: z.number().int().min(0), groupsSkipped: z.number().int().min(0) }),
  intro: z.strictObject({ text: z.string().max(4096) }),
  quota: z.strictObject({ visible: z.boolean() }),
  "room-discovery": z.strictObject({ on: z.boolean(), available: z.boolean(), revision: epoch }),
  "room-remove": z.strictObject({}),
  test: z.strictObject({ test: hubTestViewSchema }),
} as const;
export const OWNER_ERROR_CODES = ["invalid", "not-found", "conflict", "denied", "stale", "unsupported", "limited", "unavailable", "owner-ineligible", "not-longer"] as const;
export type OwnerErrorCode = typeof OWNER_ERROR_CODES[number];
const ok = <O extends OwnerOp>(op: O) => z.strictObject({ ok: z.literal(true), op: z.literal(op), value: values[op] });
export const ownerResultSchema = z.union([
  z.discriminatedUnion("op", [ok("view"), ok("detail"), ok("grants"), ok("search"), ok("grant-preview"), ok("previous-view"), ok("activity"), ok("rooms"),
    ok("grant"), ok("extend"), ok("revoke"), ok("sharing"), ok("previous-use"), ok("intro"), ok("quota"), ok("room-discovery"), ok("room-remove"), ok("test")]),
  z.strictObject({ ok: z.literal(false), code: z.enum(OWNER_ERROR_CODES), retryable: z.boolean() }),
]);
export type HubOwnerResult = z.infer<typeof ownerResultSchema>;
export type OwnerValue<O extends OwnerOp> = z.infer<(typeof values)[O]>;
